---------------------------- MODULE WindowsSandbox ----------------------------
EXTENDS Naturals, TLC

CONSTANTS Calls, MaxRestarts

ASSUME MaxRestarts \in Nat

Settings == {"unset", "mxc", "none"}
Tools == {"bash", "pwsh"}
Kinds == {"deny", "hosts", "ask", "allow"}
Phases == {"idle", "waitAnswer", "launching",
           "running", "draining", "aborting", "reaping",
           "finished", "refused", "rejected", "notRun", "cancelled"}
BeforeLaunch == {"waitAnswer"}
KeeperPhases == {"launching", "running", "draining", "aborting", "reaping"}
Terminal == {"finished", "refused", "rejected", "notRun", "cancelled"}
Sandboxes == {"mxc", "none"}
Answers == {"none", "human", "policy"}

VARIABLES setting, usable, restarts,
          tool, kind, phase, sandbox, backend, admSetting, admUsable,
          answer, launched, started, groupAlive, pinsHeld

rtVars == <<setting, usable, restarts>>
admVars == <<tool, kind, sandbox, backend, admSetting, admUsable, answer>>
keeperVars == <<launched, started, groupAlive, pinsHeld>>
callVars == <<phase, admVars, keeperVars>>
vars == <<rtVars, callVars>>

Symmetry == Permutations(Calls)

TypeOK ==
    /\ setting \in Settings
    /\ usable \in BOOLEAN
    /\ restarts \in 0..MaxRestarts
    /\ tool \in [Calls -> Tools]
    /\ kind \in [Calls -> Kinds]
    /\ phase \in [Calls -> Phases]
    /\ sandbox \in [Calls -> Sandboxes \cup {"pending"}]
    /\ backend \in [Calls -> Sandboxes \cup {"pending"}]
    /\ admSetting \in [Calls -> Settings \cup {"pending"}]
    /\ admUsable \in [Calls -> BOOLEAN]
    /\ answer \in [Calls -> Answers]
    /\ launched \in [Calls -> BOOLEAN]
    /\ started \in [Calls -> BOOLEAN]
    /\ groupAlive \in [Calls -> BOOLEAN]
    /\ pinsHeld \in [Calls -> BOOLEAN]

Init ==
    /\ setting \in Settings
    /\ usable \in BOOLEAN
    /\ restarts = 0
    /\ tool \in [Calls -> Tools]
    /\ kind \in [Calls -> Kinds]
    /\ phase = [c \in Calls |-> "idle"]
    /\ sandbox = [c \in Calls |-> "pending"]
    /\ backend = [c \in Calls |-> "pending"]
    /\ admSetting = [c \in Calls |-> "pending"]
    /\ admUsable = [c \in Calls |-> FALSE]
    /\ answer = [c \in Calls |-> "none"]
    /\ launched = [c \in Calls |-> FALSE]
    /\ started = [c \in Calls |-> FALSE]
    /\ groupAlive = [c \in Calls |-> FALSE]
    /\ pinsHeld = [c \in Calls |-> FALSE]

Set(f, k, v) == [f EXCEPT ![k] = v]

RuntimeStarted == ~(setting = "mxc" /\ ~usable)

RuntimeSandbox ==
    IF setting # "none" /\ usable THEN "mxc" ELSE "none"

BackendFor(c, s) == IF tool[c] = "pwsh" /\ s = "mxc" THEN "mxc" ELSE "none"

NeedsAnswer(c, b) == b = "none" \/ kind[c] = "ask"

CancelledPhase(p) ==
    CASE p \in BeforeLaunch -> "cancelled"
      [] p = "launching" -> "aborting"
      [] OTHER -> p

ReplaceRuntime ==
    /\ restarts < MaxRestarts
    /\ restarts' = restarts + 1
    /\ setting' \in Settings
    /\ usable' \in BOOLEAN
    /\ phase' = [c \in Calls |-> CancelledPhase(phase[c])]
    /\ UNCHANGED <<admVars, keeperVars>>

Admit(c) ==
    /\ phase[c] = "idle"
    /\ RuntimeStarted
    /\ LET s == RuntimeSandbox
           b == BackendFor(c, s)
       IN /\ sandbox' = Set(sandbox, c, s)
          /\ backend' = Set(backend, c, b)
          /\ admSetting' = Set(admSetting, c, setting)
          /\ admUsable' = Set(admUsable, c, usable)
          /\ IF kind[c] \in {"deny", "hosts"}
               THEN /\ phase' = Set(phase, c, "refused")
                    /\ UNCHANGED launched
               ELSE IF NeedsAnswer(c, b)
                 THEN /\ phase' = Set(phase, c, "waitAnswer")
                      /\ UNCHANGED launched
                 ELSE /\ phase' = Set(phase, c, "launching")
                      /\ launched' = Set(launched, c, TRUE)
    /\ UNCHANGED <<rtVars, tool, kind, answer, started, groupAlive, pinsHeld>>

Cancel(c) ==
    /\ phase[c] \in BeforeLaunch \cup {"launching"}
    /\ phase' = Set(phase, c, CancelledPhase(phase[c]))
    /\ UNCHANGED <<rtVars, admVars, keeperVars>>

Approve(c, who) ==
    /\ answer' = Set(answer, c, who)
    /\ phase' = Set(phase, c, "launching")
    /\ launched' = Set(launched, c, TRUE)

Reject(c) ==
    /\ phase' = Set(phase, c, "rejected")
    /\ UNCHANGED <<answer, launched>>

HumanAnswer(c) ==
    /\ phase[c] = "waitAnswer"
    /\ Approve(c, "human") \/ Reject(c)
    /\ UNCHANGED <<rtVars, tool, kind, sandbox, backend, admSetting, admUsable,
                   started, groupAlive, pinsHeld>>

PolicyAnswer(c) ==
    /\ phase[c] = "waitAnswer"
    /\ backend[c] = "mxc"
    /\ Approve(c, "policy") \/ Reject(c)
    /\ UNCHANGED <<rtVars, tool, kind, sandbox, backend, admSetting, admUsable,
                   started, groupAlive, pinsHeld>>

CanStart(c) == backend[c] = "none" \/ pinsHeld[c]

KeeperTakePins(c) ==
    /\ backend[c] = "mxc" /\ ~pinsHeld[c] /\ ~started[c]
    /\ pinsHeld' = Set(pinsHeld, c, TRUE)
    /\ UNCHANGED <<started, groupAlive>>

KeeperStartGroup(c) ==
    /\ CanStart(c) /\ ~started[c]
    /\ started' = Set(started, c, TRUE)
    /\ groupAlive' = Set(groupAlive, c, TRUE)
    /\ UNCHANGED pinsHeld

Launch(c) ==
    /\ phase[c] = "launching"
    /\ \/ /\ KeeperTakePins(c)
          /\ UNCHANGED phase
       \/ /\ backend[c] = "mxc" /\ ~pinsHeld[c]
          /\ phase' = Set(phase, c, "notRun")
          /\ UNCHANGED <<started, groupAlive, pinsHeld>>
       \/ /\ KeeperStartGroup(c)
          /\ phase' = Set(phase, c, "running")
       \/ /\ CanStart(c)
          /\ phase' = Set(phase, c, "notRun")
          /\ pinsHeld' = Set(pinsHeld, c, FALSE)
          /\ UNCHANGED <<started, groupAlive>>
    /\ UNCHANGED <<rtVars, admVars, launched>>

LateKeeperStep(c) ==
    /\ phase[c] = "aborting"
    /\ KeeperTakePins(c) \/ KeeperStartGroup(c)
    /\ UNCHANGED <<rtVars, phase, admVars, launched>>

KeeperTerminate(c) ==
    /\ phase[c] = "aborting"
    /\ phase' = Set(phase, c, "reaping")
    /\ UNCHANGED <<rtVars, admVars, keeperVars>>

GroupGone(c) ==
    /\ phase[c] \in {"running", "reaping"}
    /\ groupAlive[c]
    /\ groupAlive' = Set(groupAlive, c, FALSE)
    /\ phase' = Set(phase, c,
                    IF phase[c] = "reaping" THEN "reaping"
                    ELSE IF pinsHeld[c] THEN "draining" ELSE "finished")
    /\ UNCHANGED <<rtVars, admVars, launched, started, pinsHeld>>

ReleasePins(c) ==
    /\ phase[c] \in {"draining", "reaping"}
    /\ ~groupAlive[c]
    /\ pinsHeld[c]
    /\ pinsHeld' = Set(pinsHeld, c, FALSE)
    /\ phase' = Set(phase, c, IF phase[c] = "draining" THEN "finished" ELSE "reaping")
    /\ UNCHANGED <<rtVars, admVars, launched, started, groupAlive>>

KeeperGone(c) ==
    /\ phase[c] = "reaping"
    /\ ~groupAlive[c] /\ ~pinsHeld[c]
    /\ phase' = Set(phase, c, "cancelled")
    /\ UNCHANGED <<rtVars, admVars, keeperVars>>

Done == \A c \in Calls : phase[c] \in Terminal \cup {"idle"}

Terminated == Done /\ UNCHANGED vars

Next ==
    \/ ReplaceRuntime
    \/ \E c \in Calls :
        \/ Admit(c) \/ Cancel(c) \/ HumanAnswer(c) \/ PolicyAnswer(c)
        \/ Launch(c) \/ LateKeeperStep(c) \/ KeeperTerminate(c)
        \/ GroupGone(c) \/ ReleasePins(c) \/ KeeperGone(c)
    \/ Terminated

Fairness ==
    \A c \in Calls :
        /\ WF_vars(HumanAnswer(c) \/ PolicyAnswer(c))
        /\ WF_vars(Launch(c))
        /\ WF_vars(KeeperTerminate(c))
        /\ WF_vars(GroupGone(c))
        /\ WF_vars(ReleasePins(c))
        /\ WF_vars(KeeperGone(c))

Spec == Init /\ [][Next]_vars /\ Fairness

UnconfinedRequiresHuman ==
    \A c \in Calls : (started[c] /\ backend[c] = "none") => answer[c] = "human"

FreeConfinedRunsUnasked ==
    \A c \in Calls : (launched[c] /\ backend[c] = "mxc" /\ kind[c] = "allow") =>
        answer[c] = "none"

ConfinedOnlyPowerShellInMxcRuntime ==
    \A c \in Calls : (started[c] /\ backend[c] = "mxc") =>
        /\ sandbox[c] = "mxc"
        /\ admUsable[c]
        /\ admSetting[c] \in {"unset", "mxc"}
        /\ tool[c] = "pwsh"

MxcRuntimePowerShellNeverUnconfined ==
    \A c \in Calls : (tool[c] = "pwsh" /\ sandbox[c] = "mxc") => backend[c] = "mxc"

ExplicitMxcNeverInUnusableRuntime ==
    \A c \in Calls : admSetting[c] = "mxc" =>
        /\ admUsable[c]
        /\ sandbox[c] = "mxc"

DefaultUnconfinedOnlyWhenUnusable ==
    \A c \in Calls : (admSetting[c] = "unset" /\ sandbox[c] = "none") => ~admUsable[c]

ExplicitNoneNeverConfined ==
    \A c \in Calls : admSetting[c] = "none" => backend[c] = "none"

BashNeverConfined ==
    \A c \in Calls : tool[c] = "bash" => backend[c] # "mxc"

PinsCoverRun ==
    \A c \in Calls :
        /\ (groupAlive[c] /\ backend[c] = "mxc") => pinsHeld[c]
        /\ pinsHeld[c] => phase[c] \in KeeperPhases
        /\ groupAlive[c] => phase[c] \in KeeperPhases
        /\ (phase[c] \in Terminal) => (~pinsHeld[c] /\ ~groupAlive[c])

NoLiveGroupAtRest ==
    \A c \in Calls : phase[c] \in Terminal => ~groupAlive[c]

PolicyRespected ==
    \A c \in Calls : started[c] =>
        /\ kind[c] \notin {"deny", "hosts"}
        /\ kind[c] = "ask" => answer[c] \in {"human", "policy"}
        /\ backend[c] = "none" => answer[c] = "human"

NamedHostsNeverRun ==
    \A c \in Calls : started[c] => kind[c] # "hosts"

TerminalFailuresNeverRun ==
    \A c \in Calls :
        /\ phase[c] \in {"refused", "rejected", "notRun"} => ~started[c]
        /\ ~launched[c] => ~started[c]

SubmittedCallSettles ==
    \A c \in Calls : (phase[c] # "idle") ~> (phase[c] \in Terminal)
=============================================================================

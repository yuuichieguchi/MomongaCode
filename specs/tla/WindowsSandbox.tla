---------------------------- MODULE WindowsSandbox ----------------------------
EXTENDS Naturals, FiniteSets, TLC

CONSTANTS Calls, Identities, NoId,
          MaxIdentityChanges, MaxRestarts, MaxSettingChanges

ASSUME NoId \notin Identities
ASSUME MaxIdentityChanges \in Nat /\ MaxRestarts \in Nat /\ MaxSettingChanges \in Nat

Settings == {"unset", "mxc", "none"}
Kinds == {"deny", "hosts", "ask", "allow"}
Results == {"pass", "fail"}
Phases == {"idle", "submitted", "waitMeasure", "waitAnswer", "launching",
           "running", "draining", "aborting", "reaping",
           "finished", "refused", "cancelled"}
BeforeLaunch == {"submitted", "waitMeasure", "waitAnswer"}
KeeperPhases == {"launching", "running", "draining", "aborting", "reaping"}
Terminal == {"finished", "refused", "cancelled"}
Backends == {"pending", "mxc", "none"}
Answers == {"none", "human", "policy"}

NoVerdict == [identity |-> NoId, result |-> "none"]
Verdicts == {NoVerdict} \cup [identity : Identities, result : Results]

VARIABLES setting, identity, capable, verdict, meas, gen,
          idChanges, setChanges, staleWrote,
          kind, phase, backend, admSetting, admId, admVerdict,
          answer, launched, started, groupAlive, pinsHeld

envVars == <<setting, identity, capable, idChanges, setChanges>>
measVars == <<verdict, meas, gen, staleWrote>>
admVars == <<kind, backend, admSetting, admId, admVerdict, answer>>
keeperVars == <<launched, started, groupAlive, pinsHeld>>
callVars == <<phase, admVars, keeperVars>>
vars == <<envVars, measVars, callVars>>

Symmetry == Permutations(Calls) \cup Permutations(Identities)

TypeOK ==
    /\ setting \in Settings
    /\ identity \in Identities
    /\ capable \in [Identities -> BOOLEAN]
    /\ verdict \in Verdicts
    /\ meas \subseteq [ident : Identities, gen : 0..MaxRestarts]
    /\ gen \in 0..MaxRestarts
    /\ idChanges \in 0..MaxIdentityChanges
    /\ setChanges \in 0..MaxSettingChanges
    /\ staleWrote \in BOOLEAN
    /\ kind \in [Calls -> Kinds]
    /\ phase \in [Calls -> Phases]
    /\ backend \in [Calls -> Backends]
    /\ admSetting \in [Calls -> Settings \cup {"pending"}]
    /\ admId \in [Calls -> Identities \cup {NoId}]
    /\ admVerdict \in [Calls -> Results \cup {"none"}]
    /\ answer \in [Calls -> Answers]
    /\ launched \in [Calls -> BOOLEAN]
    /\ started \in [Calls -> BOOLEAN]
    /\ groupAlive \in [Calls -> BOOLEAN]
    /\ pinsHeld \in [Calls -> BOOLEAN]

Init ==
    /\ setting \in Settings
    /\ identity \in Identities
    /\ capable \in [Identities -> BOOLEAN]
    /\ verdict = NoVerdict
    /\ meas = {}
    /\ gen = 0
    /\ idChanges = 0
    /\ setChanges = 0
    /\ staleWrote = FALSE
    /\ kind \in [Calls -> Kinds]
    /\ phase = [c \in Calls |-> "idle"]
    /\ backend = [c \in Calls |-> "pending"]
    /\ admSetting = [c \in Calls |-> "pending"]
    /\ admId = [c \in Calls |-> NoId]
    /\ admVerdict = [c \in Calls |-> "none"]
    /\ answer = [c \in Calls |-> "none"]
    /\ launched = [c \in Calls |-> FALSE]
    /\ started = [c \in Calls |-> FALSE]
    /\ groupAlive = [c \in Calls |-> FALSE]
    /\ pinsHeld = [c \in Calls |-> FALSE]

Set(f, k, v) == [f EXCEPT ![k] = v]

CurrentVerdict == IF verdict.identity = identity THEN verdict.result ELSE "none"

NeedsAnswer(c, b) == b = "none" \/ kind[c] = "ask"

ChangeIdentity ==
    /\ idChanges < MaxIdentityChanges
    /\ \E i \in Identities \ {identity} : identity' = i
    /\ idChanges' = idChanges + 1
    /\ UNCHANGED <<setting, capable, setChanges, measVars, callVars>>

ChangeSetting ==
    /\ setChanges < MaxSettingChanges
    /\ \E s \in Settings \ {setting} : setting' = s
    /\ setChanges' = setChanges + 1
    /\ UNCHANGED <<identity, capable, idChanges, measVars, callVars>>

CancelledPhase(p) ==
    CASE p \in BeforeLaunch -> "cancelled"
      [] p = "launching" -> "aborting"
      [] OTHER -> p

Restart ==
    /\ gen < MaxRestarts
    /\ gen' = gen + 1
    /\ phase' = [c \in Calls |-> CancelledPhase(phase[c])]
    /\ UNCHANGED <<envVars, verdict, meas, staleWrote, admVars, keeperVars>>

Submit(c) ==
    /\ phase[c] = "idle"
    /\ phase' = Set(phase, c, "submitted")
    /\ UNCHANGED <<envVars, measVars, admVars, keeperVars>>

Cancel(c) ==
    /\ phase[c] \in BeforeLaunch \cup {"launching"}
    /\ phase' = Set(phase, c, CancelledPhase(phase[c]))
    /\ UNCHANGED <<envVars, measVars, admVars, keeperVars>>

Admitted(c, b) ==
    /\ backend' = Set(backend, c, b)
    /\ admSetting' = Set(admSetting, c, setting)
    /\ admId' = Set(admId, c, IF setting = "none" THEN NoId ELSE identity)
    /\ admVerdict' = Set(admVerdict, c, IF setting = "none" THEN "none" ELSE CurrentVerdict)
    /\ IF NeedsAnswer(c, b)
         THEN /\ phase' = Set(phase, c, "waitAnswer")
              /\ UNCHANGED launched
         ELSE /\ phase' = Set(phase, c, "launching")
              /\ launched' = Set(launched, c, TRUE)

NotAdmitted(c, p) ==
    /\ phase' = Set(phase, c, p)
    /\ UNCHANGED <<backend, admSetting, admId, admVerdict, launched>>

Admit(c) ==
    /\ phase[c] \in {"submitted", "waitMeasure"}
    /\ \/ /\ kind[c] \in {"deny", "hosts"}
          /\ NotAdmitted(c, "refused")
       \/ /\ kind[c] \in {"ask", "allow"}
          /\ \/ /\ setting = "none"
                /\ Admitted(c, "none")
             \/ /\ setting # "none"
                /\ CurrentVerdict = "pass"
                /\ Admitted(c, "mxc")
             \/ /\ setting = "mxc"
                /\ CurrentVerdict = "fail"
                /\ NotAdmitted(c, "refused")
             \/ /\ setting = "unset"
                /\ CurrentVerdict = "fail"
                /\ Admitted(c, "none")
             \/ /\ setting # "none"
                /\ CurrentVerdict = "none"
                /\ phase[c] = "submitted"
                /\ NotAdmitted(c, "waitMeasure")
    /\ UNCHANGED <<envVars, measVars, kind, answer, started, groupAlive, pinsHeld>>

StartMeasure ==
    /\ \E c \in Calls : phase[c] = "waitMeasure"
    /\ CurrentVerdict = "none"
    /\ ~\E m \in meas : m.gen = gen
    /\ meas' = meas \cup {[ident |-> identity, gen |-> gen]}
    /\ UNCHANGED <<envVars, verdict, gen, staleWrote, callVars>>

Publishes(m) == m.gen = gen /\ m.ident = identity

FinishMeasure ==
    /\ \E m \in meas :
        /\ meas' = meas \ {m}
        /\ verdict' = IF Publishes(m)
                        THEN [identity |-> m.ident,
                              result |-> IF capable[m.ident] THEN "pass" ELSE "fail"]
                        ELSE verdict
        /\ staleWrote' = (staleWrote \/ (verdict' # verdict /\ m.gen # gen))
    /\ UNCHANGED <<envVars, gen, callVars>>

Approve(c, who) ==
    /\ answer' = Set(answer, c, who)
    /\ phase' = Set(phase, c, "launching")
    /\ launched' = Set(launched, c, TRUE)

Reject(c) ==
    /\ phase' = Set(phase, c, "refused")
    /\ UNCHANGED <<answer, launched>>

HumanAnswer(c) ==
    /\ phase[c] = "waitAnswer"
    /\ Approve(c, "human") \/ Reject(c)
    /\ UNCHANGED <<envVars, measVars, kind, backend, admSetting, admId,
                   admVerdict, started, groupAlive, pinsHeld>>

PolicyAnswer(c) ==
    /\ phase[c] = "waitAnswer"
    /\ backend[c] = "mxc"
    /\ Approve(c, "policy") \/ Reject(c)
    /\ UNCHANGED <<envVars, measVars, kind, backend, admSetting, admId,
                   admVerdict, started, groupAlive, pinsHeld>>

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
          /\ phase' = Set(phase, c, "refused")
          /\ UNCHANGED <<started, groupAlive, pinsHeld>>
       \/ /\ KeeperStartGroup(c)
          /\ phase' = Set(phase, c, "running")
       \/ /\ CanStart(c)
          /\ phase' = Set(phase, c, "refused")
          /\ pinsHeld' = Set(pinsHeld, c, FALSE)
          /\ UNCHANGED <<started, groupAlive>>
    /\ UNCHANGED <<envVars, measVars, admVars, launched>>

LateKeeperStep(c) ==
    /\ phase[c] = "aborting"
    /\ KeeperTakePins(c) \/ KeeperStartGroup(c)
    /\ UNCHANGED <<envVars, measVars, phase, admVars, launched>>

KeeperTerminate(c) ==
    /\ phase[c] = "aborting"
    /\ phase' = Set(phase, c, "reaping")
    /\ UNCHANGED <<envVars, measVars, admVars, keeperVars>>

GroupGone(c) ==
    /\ phase[c] \in {"running", "reaping"}
    /\ groupAlive[c]
    /\ groupAlive' = Set(groupAlive, c, FALSE)
    /\ phase' = Set(phase, c,
                    IF phase[c] = "reaping" THEN "reaping"
                    ELSE IF pinsHeld[c] THEN "draining" ELSE "finished")
    /\ UNCHANGED <<envVars, measVars, admVars, launched, started, pinsHeld>>

ReleasePins(c) ==
    /\ phase[c] \in {"draining", "reaping"}
    /\ ~groupAlive[c]
    /\ pinsHeld[c]
    /\ pinsHeld' = Set(pinsHeld, c, FALSE)
    /\ phase' = Set(phase, c, IF phase[c] = "draining" THEN "finished" ELSE "reaping")
    /\ UNCHANGED <<envVars, measVars, admVars, launched, started, groupAlive>>

KeeperGone(c) ==
    /\ phase[c] = "reaping"
    /\ ~groupAlive[c] /\ ~pinsHeld[c]
    /\ phase' = Set(phase, c, "cancelled")
    /\ UNCHANGED <<envVars, measVars, admVars, keeperVars>>

Done == \A c \in Calls : phase[c] \in Terminal \cup {"idle"}

Terminated == Done /\ UNCHANGED vars

Next ==
    \/ ChangeIdentity \/ ChangeSetting \/ Restart
    \/ StartMeasure \/ FinishMeasure
    \/ \E c \in Calls :
        \/ Submit(c) \/ Cancel(c) \/ Admit(c)
        \/ HumanAnswer(c) \/ PolicyAnswer(c)
        \/ Launch(c) \/ LateKeeperStep(c) \/ KeeperTerminate(c)
        \/ GroupGone(c) \/ ReleasePins(c) \/ KeeperGone(c)
    \/ Terminated

Fairness ==
    /\ WF_vars(StartMeasure)
    /\ WF_vars(FinishMeasure)
    /\ \A c \in Calls :
        /\ WF_vars(Admit(c))
        /\ WF_vars(HumanAnswer(c) \/ PolicyAnswer(c))
        /\ WF_vars(Launch(c))
        /\ WF_vars(KeeperTerminate(c))
        /\ WF_vars(GroupGone(c))
        /\ WF_vars(ReleasePins(c))
        /\ WF_vars(KeeperGone(c))

Spec == Init /\ [][Next]_vars /\ Fairness

UnconfinedRequiresHuman ==
    \A c \in Calls : (started[c] /\ backend[c] = "none") => answer[c] = "human"

ConfinedRequiresPass ==
    \A c \in Calls : (started[c] /\ backend[c] = "mxc") =>
        /\ admId[c] \in Identities
        /\ admVerdict[c] = "pass"
        /\ capable[admId[c]]

ExplicitSandboxNeverUnconfined ==
    \A c \in Calls : admSetting[c] = "mxc" => backend[c] # "none"

DefaultUnconfinedOnlyAfterFail ==
    \A c \in Calls : (admSetting[c] = "unset" /\ backend[c] = "none") =>
        /\ admId[c] \in Identities
        /\ admVerdict[c] = "fail"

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
        /\ kind[c] # "deny"
        /\ NeedsAnswer(c, backend[c]) => answer[c] \in {"human", "policy"}
        /\ backend[c] = "none" => answer[c] = "human"

NamedHostsNeverRun ==
    \A c \in Calls : started[c] => kind[c] # "hosts"

TerminalFailuresNeverRun ==
    \A c \in Calls :
        /\ phase[c] = "refused" => ~started[c]
        /\ ~launched[c] => ~started[c]

StaleMeasurementNeverPublished ==
    /\ verdict.identity \in Identities =>
           verdict.result = IF capable[verdict.identity] THEN "pass" ELSE "fail"
    /\ ~staleWrote

OneMeasurement ==
    Cardinality({m \in meas : m.gen = gen}) <= 1

SubmittedCallSettles ==
    \A c \in Calls : (phase[c] # "idle") ~> (phase[c] \in Terminal)
=============================================================================

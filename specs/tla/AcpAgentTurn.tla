---------------------------- MODULE AcpAgentTurn ----------------------------
EXTENDS Naturals, FiniteSets

CONSTANTS
    Runs,
    MaxGen,
    MaxCrashes,
    MaxOpens,
    NoGen,
    HoldIgnoresWaiting,
    NoWaitingRequeue,
    NoLeaseRequeue,
    CancelNoAnswer,
    SteerSecondTurn,
    ExitKeepsPending,
    StopIgnoresStopping,
    RetryStart,
    ResendAfterRestart,
    PromptWhileOpen,
    WrongOption,
    SecondDelivery,
    CloseNoWake,
    NoStopDeadline,
    NoAnswerWake

ASSUME /\ Runs \in Nat /\ Runs >= 1
       /\ MaxGen \in Nat /\ MaxGen >= 1
       /\ MaxCrashes \in Nat
       /\ MaxOpens \in Nat
       /\ \A f \in {NoGen, HoldIgnoresWaiting, NoWaitingRequeue, NoLeaseRequeue,
                    CancelNoAnswer, SteerSecondTurn, ExitKeepsPending,
                    StopIgnoresStopping, RetryStart, ResendAfterRestart,
                    PromptWhileOpen, WrongOption, SecondDelivery, CloseNoWake,
                    NoStopDeadline, NoAnswerWake} : f \in BOOLEAN

RunIds == 1..Runs

Statuses == {"NONE", "QUEUED", "RUNNING", "WAITING_HUMAN", "CANCELLING", "DONE"}

Live == {"QUEUED", "RUNNING", "WAITING_HUMAN", "CANCELLING"}

HeldStatuses == IF HoldIgnoresWaiting THEN Live \ {"WAITING_HUMAN"} ELSE Live

Options == {"allow", "deny"}

NoAppr == [st |-> "none", g |-> 0, v |-> "none"]

ApprSet == {NoAppr} \cup
           [st : {"pending", "resolved", "withdrawn", "done"}, g : 1..MaxGen, v : {"none"} \cup Options]

OutSet == {"none", "twice"} \cup Options

MaxSent == IF ResendAfterRestart THEN 2 ELSE 1

VARIABLES proc, gen, open, reqs, agyReq, cancelSent,
          appr, out, reg, badSend,
          run, claim, sent, starts,
          client, opens, crashes, booted, lost, wake

vars == <<proc, gen, open, reqs, agyReq, cancelSent,
          appr, out, reg, badSend,
          run, claim, sent, starts,
          client, opens, crashes, booted, lost, wake>>

-----------------------------------------------------------------------------

Withdraw(a) == IF a.st = "pending" THEN [a EXCEPT !.st = "withdrawn"] ELSE a

WithdrawUnless(a, keep) == IF keep THEN a ELSE Withdraw(a)

Held == client \/ \E r \in RunIds : run[r] \in Live

HeldSeen == client \/ \E r \in RunIds : run[r] \in HeldStatuses

SameTurn(r) == appr[r].g = gen /\ r \in open

Route(r) ==
    /\ reg[r]
    /\ appr[r].st = "resolved"
    /\ (NoGen \/ SameTurn(r))

Resume(r) ==
    /\ appr[r].st = "withdrawn"
    /\ appr[r].g = gen
    /\ r \in open

Promptable(r) == sent[r] = 0 \/ (ResendAfterRestart /\ sent[r] < MaxSent)

PromptTargets == IF StopIgnoresStopping THEN {"ready", "stopping"} ELSE {"ready"}

Mark(x) == IF badSend = "none" THEN x ELSE badSend

Delivered(r) == IF WrongOption THEN "allow" ELSE appr[r].v

Wakes == proc # "none"

EndedSet(F) ==
    /\ run' = [q \in RunIds |-> IF q \in F THEN "DONE" ELSE run[q]]
    /\ claim' = [q \in RunIds |-> IF q \in F THEN FALSE ELSE claim[q]]
    /\ appr' = [q \in RunIds |-> IF q \in F THEN Withdraw(appr[q]) ELSE appr[q]]
    /\ reg' = [q \in RunIds |-> IF q \in F THEN FALSE ELSE reg[q]]

Ended(r) == EndedSet({r}) /\ wake' = Wakes

StartLost ==
    IF RetryStart THEN {}
    ELSE {r \in RunIds : claim[r] /\ run[r] = "RUNNING" /\ sent[r] = 0 /\ starts[r] >= 1}

-----------------------------------------------------------------------------

Init ==
    /\ proc = "none"
    /\ gen = 0
    /\ open = {}
    /\ reqs = {}
    /\ agyReq = FALSE
    /\ cancelSent = FALSE
    /\ appr = [r \in RunIds |-> NoAppr]
    /\ out = [r \in RunIds |-> "none"]
    /\ reg = [r \in RunIds |-> FALSE]
    /\ badSend = "none"
    /\ run = [r \in RunIds |-> "NONE"]
    /\ claim = [r \in RunIds |-> FALSE]
    /\ sent = [r \in RunIds |-> 0]
    /\ starts = [r \in RunIds |-> 0]
    /\ client = FALSE
    /\ opens = 0
    /\ crashes = 0
    /\ booted = TRUE
    /\ lost = {}
    /\ wake = FALSE

Prompt(r) ==
    /\ run[r] = "NONE"
    /\ \A q \in RunIds : q < r => run[q] # "NONE"
    /\ run' = [run EXCEPT ![r] = "QUEUED"]
    /\ UNCHANGED <<proc, gen, open, reqs, agyReq, cancelSent, appr, out, reg, badSend,
                   claim, sent, starts, client, opens, crashes, booted, lost, wake>>

Steer(r) ==
    /\ claim[r]
    /\ run[r] = "RUNNING"
    /\ open = {r}
    /\ proc = "ready"
    /\ reqs = {"first"}
    /\ ~agyReq
    /\ ~cancelSent
    /\ reqs' = {"first", "steer"}
    /\ UNCHANGED <<proc, gen, open, agyReq, cancelSent, appr, out, reg, badSend,
                   run, claim, sent, starts, client, opens, crashes, booted, lost, wake>>

ClientOpen ==
    /\ ~client
    /\ opens < MaxOpens
    /\ client' = TRUE
    /\ opens' = opens + 1
    /\ UNCHANGED <<proc, gen, open, reqs, agyReq, cancelSent, appr, out, reg, badSend,
                   run, claim, sent, starts, crashes, booted, lost, wake>>

ClientClose ==
    /\ client
    /\ client' = FALSE
    /\ wake' = IF CloseNoWake THEN wake ELSE Wakes
    /\ UNCHANGED <<proc, gen, open, reqs, agyReq, cancelSent, appr, out, reg, badSend,
                   run, claim, sent, starts, opens, crashes, booted, lost>>

PersonAnswer(r, v) ==
    /\ appr[r].st = "pending"
    /\ appr' = [appr EXCEPT ![r].st = "resolved", ![r].v = v]
    /\ run' = [run EXCEPT ![r] = IF @ = "WAITING_HUMAN" /\ ~NoAnswerWake THEN "QUEUED" ELSE @]
    /\ UNCHANGED <<proc, gen, open, reqs, agyReq, cancelSent, out, reg, badSend,
                   claim, sent, starts, client, opens, crashes, booted, lost, wake>>

Cancel(r) ==
    /\ run[r] \in {"QUEUED", "RUNNING", "WAITING_HUMAN"}
    /\ run' = [run EXCEPT ![r] = "CANCELLING"]
    /\ claim' = [claim EXCEPT ![r] = FALSE]
    /\ UNCHANGED <<proc, gen, open, reqs, agyReq, cancelSent, appr, out, reg, badSend,
                   sent, starts, client, opens, crashes, booted, lost, wake>>

Claim(r) ==
    /\ booted
    /\ run[r] = "QUEUED"
    /\ sent[r] = 0
    /\ run' = [run EXCEPT ![r] = "RUNNING"]
    /\ claim' = [claim EXCEPT ![r] = TRUE]
    /\ UNCHANGED <<proc, gen, open, reqs, agyReq, cancelSent, appr, out, reg, badSend,
                   sent, starts, client, opens, crashes, booted, lost, wake>>

StartProcess(r) ==
    /\ booted
    /\ proc = "none"
    /\ gen < MaxGen
    /\ claim[r]
    /\ run[r] = "RUNNING"
    /\ Promptable(r)
    /\ proc' = "starting"
    /\ gen' = gen + 1
    /\ starts' = [starts EXCEPT ![r] = @ + 1]
    /\ UNCHANGED <<open, reqs, agyReq, cancelSent, appr, out, reg, badSend,
                   run, claim, sent, client, opens, crashes, booted, lost, wake>>

ProcessReady ==
    /\ proc = "starting"
    /\ proc' = "ready"
    /\ UNCHANGED <<gen, open, reqs, agyReq, cancelSent, appr, out, reg, badSend,
                   run, claim, sent, starts, client, opens, crashes, booted, lost, wake>>

GenBoundReached(r) ==
    /\ gen = MaxGen
    /\ claim[r]
    /\ run[r] = "RUNNING"
    /\ sent[r] = 0
    /\ proc = "none"
    /\ Ended(r)
    /\ UNCHANGED <<proc, gen, open, reqs, agyReq, cancelSent, out, badSend,
                   sent, starts, client, opens, crashes, booted, lost>>

SendPrompt(r) ==
    /\ claim[r]
    /\ run[r] = "RUNNING"
    /\ proc \in PromptTargets
    /\ (open = {} \/ PromptWhileOpen)
    /\ r \notin open
    /\ Promptable(r)
    /\ sent' = [sent EXCEPT ![r] = @ + 1]
    /\ starts' = [starts EXCEPT ![r] = 0]
    /\ open' = open \cup {r}
    /\ reqs' = {"first"}
    /\ badSend' = IF proc = "stopping" THEN Mark("stopping") ELSE badSend
    /\ UNCHANGED <<proc, gen, agyReq, cancelSent, appr, out, reg,
                   run, claim, client, opens, crashes, booted, lost, wake>>

YieldWaitingHuman(r) ==
    /\ claim[r]
    /\ run[r] = "RUNNING"
    /\ appr[r].st = "pending"
    /\ run' = [run EXCEPT ![r] = "WAITING_HUMAN"]
    /\ claim' = [claim EXCEPT ![r] = FALSE]
    /\ UNCHANGED <<proc, gen, open, reqs, agyReq, cancelSent, appr, out, reg, badSend,
                   sent, starts, client, opens, crashes, booted, lost, wake>>

Reclaim(r) ==
    /\ booted
    /\ run[r] = "QUEUED"
    /\ sent[r] = 1
    /\ Route(r) \/ Resume(r)
    /\ run' = [run EXCEPT ![r] = "RUNNING"]
    /\ claim' = [claim EXCEPT ![r] = TRUE]
    /\ UNCHANGED <<proc, gen, open, reqs, agyReq, cancelSent, appr, out, reg, badSend,
                   sent, starts, client, opens, crashes, booted, lost, wake>>

InterruptAtClaim(r) ==
    /\ booted
    /\ run[r] = "QUEUED"
    /\ sent[r] = 1
    /\ ~Route(r)
    /\ ~Resume(r)
    /\ r \notin open
    /\ IF ResendAfterRestart /\ crashes > 0
       THEN /\ run' = [run EXCEPT ![r] = "RUNNING"]
            /\ claim' = [claim EXCEPT ![r] = TRUE]
            /\ UNCHANGED <<appr, reg, wake, lost>>
       ELSE /\ Ended(r)
            /\ lost' = lost \ {r}
    /\ UNCHANGED <<proc, gen, open, reqs, agyReq, cancelSent, out, badSend,
                   sent, starts, client, opens, crashes, booted>>

SendAnswer(r) ==
    /\ claim[r]
    /\ run[r] = "RUNNING"
    /\ proc = "ready"
    /\ Route(r)
    /\ badSend' = IF agyReq /\ ~SameTurn(r) THEN Mark("otherTurn") ELSE badSend
    /\ agyReq' = FALSE
    /\ out' = [out EXCEPT ![r] = IF @ # "none" THEN "twice"
                                 ELSE IF agyReq THEN Delivered(r) ELSE @]
    /\ IF SecondDelivery
       THEN UNCHANGED <<appr, reg>>
       ELSE /\ appr' = [appr EXCEPT ![r].st = IF agyReq THEN "done" ELSE "withdrawn"]
            /\ reg' = [reg EXCEPT ![r] = FALSE]
    /\ UNCHANGED <<proc, gen, open, reqs, cancelSent,
                   run, claim, sent, starts, client, opens, crashes, booted, lost, wake>>

SendAnswerLost(r) ==
    /\ claim[r]
    /\ run[r] = "RUNNING"
    /\ appr[r].st = "resolved"
    /\ ~Route(r)
    /\ r \notin open
    /\ Ended(r)
    /\ lost' = lost \ {r}
    /\ UNCHANGED <<proc, gen, open, reqs, agyReq, cancelSent, out, badSend,
                   sent, starts, client, opens, crashes, booted>>

CancelStep(r) ==
    /\ booted
    /\ run[r] = "CANCELLING"
    /\ \/ /\ r \in open
          /\ proc = "ready"
          /\ ~cancelSent
          /\ cancelSent' = TRUE
          /\ agyReq' = (agyReq /\ CancelNoAnswer)
          /\ appr' = [appr EXCEPT ![r] = IF @.st \in {"pending", "resolved"} THEN [@ EXCEPT !.st = "withdrawn"] ELSE @]
          /\ reg' = [reg EXCEPT ![r] = FALSE]
          /\ UNCHANGED <<run, claim, lost, wake>>
       \/ /\ r \notin open
          /\ Ended(r)
          /\ lost' = lost \ {r}
          /\ UNCHANGED <<agyReq, cancelSent>>
    /\ UNCHANGED <<proc, gen, open, reqs, out, badSend,
                   sent, starts, client, opens, crashes, booted>>

HoldCheck ==
    /\ proc = "ready"
    /\ wake
    /\ wake' = FALSE
    /\ proc' = IF HeldSeen THEN proc ELSE "stopping"
    /\ UNCHANGED <<gen, open, reqs, agyReq, cancelSent, appr, out, reg, badSend,
                   run, claim, sent, starts, client, opens, crashes, booted, lost>>

StoreWithdrawOnAgentCancel(r) ==
    /\ proc = "ready"
    /\ r \in open
    /\ ~agyReq
    /\ reg[r]
    /\ appr[r].st = "pending"
    /\ appr[r].g = gen
    /\ appr' = [appr EXCEPT ![r].st = "withdrawn"]
    /\ reg' = [reg EXCEPT ![r] = FALSE]
    /\ run' = [run EXCEPT ![r] = IF @ = "WAITING_HUMAN" THEN "QUEUED" ELSE @]
    /\ UNCHANGED <<proc, gen, open, reqs, agyReq, cancelSent, out, badSend,
                   claim, sent, starts, client, opens, crashes, booted, lost, wake>>

AskPermission(r) ==
    /\ proc = "ready"
    /\ r \in open
    /\ ~agyReq
    /\ ~cancelSent
    /\ run[r] \in {"RUNNING", "CANCELLING"}
    /\ appr[r].st \notin {"pending", "resolved"}
    /\ agyReq' = TRUE
    /\ appr' = [appr EXCEPT ![r] = [st |-> "pending", g |-> gen, v |-> "none"]]
    /\ out' = [out EXCEPT ![r] = "none"]
    /\ reg' = [reg EXCEPT ![r] = TRUE]
    /\ UNCHANGED <<proc, gen, open, reqs, cancelSent, badSend,
                   run, claim, sent, starts, client, opens, crashes, booted, lost, wake>>

AgentCancelsOwnRequest ==
    /\ agyReq
    /\ ~cancelSent
    /\ agyReq' = FALSE
    /\ UNCHANGED <<proc, gen, open, reqs, cancelSent, appr, out, reg, badSend,
                   run, claim, sent, starts, client, opens, crashes, booted, lost, wake>>

EndEarlierRequestOnSteer(r) ==
    /\ proc = "ready"
    /\ r \in open
    /\ reqs = {"first", "steer"}
    /\ reqs' = {"steer"}
    /\ IF SteerSecondTurn
       THEN Ended(r)
       ELSE UNCHANGED <<run, claim, appr, reg, wake>>
    /\ UNCHANGED <<proc, gen, open, agyReq, cancelSent, out, badSend,
                   sent, starts, client, opens, crashes, booted, lost>>

EndTurn(r) ==
    /\ proc = "ready"
    /\ r \in open
    /\ ~agyReq
    /\ ~cancelSent
    /\ Cardinality(reqs) = 1
    /\ open' = open \ {r}
    /\ reqs' = {}
    /\ IF run[r] \in Live
       THEN Ended(r)
       ELSE /\ wake' = TRUE
            /\ UNCHANGED <<run, claim, appr, reg>>
    /\ UNCHANGED <<proc, gen, agyReq, cancelSent, out, badSend,
                   sent, starts, client, opens, crashes, booted, lost>>

AgentCancelled(r) ==
    /\ proc = "ready"
    /\ cancelSent
    /\ ~agyReq
    /\ r \in open
    /\ open' = open \ {r}
    /\ reqs' = {}
    /\ cancelSent' = FALSE
    /\ IF run[r] \in Live
       THEN Ended(r)
       ELSE /\ wake' = TRUE
            /\ UNCHANGED <<run, claim, appr, reg>>
    /\ UNCHANGED <<proc, gen, agyReq, out, badSend,
                   sent, starts, client, opens, crashes, booted, lost>>

SweeperStopDeadline ==
    /\ ~NoStopDeadline
    /\ proc = "ready"
    /\ cancelSent
    /\ proc' = "stopping"
    /\ UNCHANGED <<gen, open, reqs, agyReq, cancelSent, appr, out, reg, badSend,
                   run, claim, sent, starts, client, opens, crashes, booted, lost, wake>>

Exit ==
    /\ proc' = "none"
    /\ open' = {}
    /\ reqs' = {}
    /\ agyReq' = FALSE
    /\ cancelSent' = FALSE
    /\ lost' = lost \cup open
    /\ EndedSet(StartLost)
    /\ wake' = FALSE
    /\ UNCHANGED <<gen, out, badSend, sent, starts, client, opens, crashes, booted>>

ProcessExit ==
    /\ proc \in {"starting", "ready"}
    /\ Exit

StopDone ==
    /\ proc = "stopping"
    /\ Exit

WatchExit(r) ==
    /\ r \in lost
    /\ lost' = lost \ {r}
    /\ IF run[r] \in Live
       THEN /\ run' = [run EXCEPT ![r] = "DONE"]
            /\ claim' = [claim EXCEPT ![r] = FALSE]
            /\ appr' = [appr EXCEPT ![r] = WithdrawUnless(@, ExitKeepsPending)]
            /\ reg' = [reg EXCEPT ![r] = FALSE]
            /\ wake' = Wakes
       ELSE UNCHANGED <<run, claim, appr, reg, wake>>
    /\ UNCHANGED <<proc, gen, open, reqs, agyReq, cancelSent, out, badSend,
                   sent, starts, client, opens, crashes, booted>>

RuntimeCrash ==
    /\ crashes < MaxCrashes
    /\ crashes' = crashes + 1
    /\ proc' = "none"
    /\ open' = {}
    /\ reqs' = {}
    /\ agyReq' = FALSE
    /\ cancelSent' = FALSE
    /\ lost' = {}
    /\ reg' = [r \in RunIds |-> FALSE]
    /\ claim' = [r \in RunIds |-> FALSE]
    /\ starts' = [r \in RunIds |-> 0]
    /\ booted' = FALSE
    /\ wake' = FALSE
    /\ UNCHANGED <<gen, appr, out, badSend, run, sent, client, opens>>

Requeued(s) ==
    \/ s = "WAITING_HUMAN" /\ ~NoWaitingRequeue
    \/ s = "RUNNING" /\ ~NoLeaseRequeue

StartupPass ==
    /\ ~booted
    /\ booted' = TRUE
    /\ run' = [r \in RunIds |-> IF Requeued(run[r]) THEN "QUEUED" ELSE run[r]]
    /\ appr' = [r \in RunIds |-> IF run[r] = "WAITING_HUMAN" /\ ~NoWaitingRequeue
                                 THEN Withdraw(appr[r]) ELSE appr[r]]
    /\ UNCHANGED <<proc, gen, open, reqs, agyReq, cancelSent, out, reg, badSend,
                   claim, sent, starts, client, opens, crashes, lost, wake>>

Done ==
    /\ \A r \in RunIds : run[r] = "DONE"
    /\ proc = "none"
    /\ lost = {}
    /\ booted

Terminated == Done /\ UNCHANGED vars

Next ==
    \/ \E r \in RunIds :
        \/ Prompt(r)
        \/ Steer(r)
        \/ \E v \in Options : PersonAnswer(r, v)
        \/ Cancel(r)
        \/ Claim(r)
        \/ StartProcess(r)
        \/ GenBoundReached(r)
        \/ SendPrompt(r)
        \/ YieldWaitingHuman(r)
        \/ Reclaim(r)
        \/ InterruptAtClaim(r)
        \/ SendAnswer(r)
        \/ SendAnswerLost(r)
        \/ CancelStep(r)
        \/ WatchExit(r)
        \/ StoreWithdrawOnAgentCancel(r)
        \/ AskPermission(r)
        \/ EndEarlierRequestOnSteer(r)
        \/ EndTurn(r)
        \/ AgentCancelled(r)
    \/ ClientOpen
    \/ ClientClose
    \/ ProcessReady
    \/ HoldCheck
    \/ AgentCancelsOwnRequest
    \/ SweeperStopDeadline
    \/ ProcessExit
    \/ StopDone
    \/ RuntimeCrash
    \/ StartupPass
    \/ Terminated

Fairness ==
    /\ \A r \in RunIds :
        /\ WF_vars(Claim(r))
        /\ WF_vars(StartProcess(r))
        /\ WF_vars(GenBoundReached(r))
        /\ WF_vars(SendPrompt(r))
        /\ WF_vars(YieldWaitingHuman(r))
        /\ WF_vars(Reclaim(r))
        /\ WF_vars(InterruptAtClaim(r))
        /\ WF_vars(SendAnswer(r))
        /\ WF_vars(SendAnswerLost(r))
        /\ WF_vars(CancelStep(r))
        /\ WF_vars(WatchExit(r))
        /\ WF_vars(StoreWithdrawOnAgentCancel(r))
    /\ WF_vars(ProcessReady)
    /\ WF_vars(HoldCheck)
    /\ WF_vars(SweeperStopDeadline)
    /\ WF_vars(StopDone)
    /\ WF_vars(StartupPass)

Spec == Init /\ [][Next]_vars /\ Fairness

-----------------------------------------------------------------------------

TypeOK ==
    /\ proc \in {"none", "starting", "ready", "stopping"}
    /\ gen \in 0..MaxGen
    /\ open \subseteq RunIds
    /\ reqs \in SUBSET {"first", "steer"}
    /\ agyReq \in BOOLEAN
    /\ cancelSent \in BOOLEAN
    /\ appr \in [RunIds -> ApprSet]
    /\ out \in [RunIds -> OutSet]
    /\ reg \in [RunIds -> BOOLEAN]
    /\ badSend \in {"none", "otherTurn", "stopping"}
    /\ run \in [RunIds -> Statuses]
    /\ claim \in [RunIds -> BOOLEAN]
    /\ sent \in [RunIds -> 0..MaxSent]
    /\ starts \in [RunIds -> 0..MaxGen]
    /\ client \in BOOLEAN
    /\ opens \in 0..MaxOpens
    /\ crashes \in 0..MaxCrashes
    /\ booted \in BOOLEAN
    /\ lost \subseteq RunIds
    /\ wake \in BOOLEAN

AnswerSameGenTurn == badSend # "otherTurn"

NoSendWhileStopping == badSend # "stopping"

OneOpenTurn == \A r \in open : run[r] \in Live

OnePromptInFlight == Cardinality(open) <= 1

NoResend == \A r \in RunIds : sent[r] <= 1

OneProcessBeforePrompt == \A r \in RunIds : starts[r] <= 1

NoRunningUnclaimed == booted => \A r \in RunIds : run[r] = "RUNNING" => claim[r]

WaitingRegistered == booted => \A r \in RunIds : run[r] = "WAITING_HUMAN" => reg[r]

CancelAnswersPending == cancelSent => ~agyReq

NoPendingOfEndedRun == \A r \in RunIds : run[r] = "DONE" => appr[r].st # "pending"

AnswerMatchesResolution == \A r \in RunIds : out[r] \in Options => out[r] = appr[r].v

AnswerOnce == \A r \in RunIds : out[r] # "twice"

NoStopWhileHeld == [][(proc = "ready" /\ proc' = "stopping" /\ ~cancelSent) => ~Held]_vars

CancelEndsTurn == \A r \in RunIds : run[r] = "CANCELLING" ~> (run[r] = "DONE" /\ r \notin open)

CrashRunsEnd == \A r \in RunIds : (~booted /\ run[r] \in Live /\ sent[r] >= 1) ~> run[r] = "DONE"

UnheldStops == (proc = "ready" /\ ~Held) ~> (proc = "none" \/ Held)

AnswerReachesAgent == \A r \in RunIds : appr[r].st = "resolved" ~> (appr[r].st \in {"done", "withdrawn"} \/ run[r] = "DONE")

=============================================================================

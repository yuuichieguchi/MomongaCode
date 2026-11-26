-------------------------- MODULE VigilSkillGuard --------------------------
EXTENDS Naturals, FiniteSets

CONSTANTS
    GuardEnabled

ASSUME GuardEnabled \in BOOLEAN

VARIABLES
    tainted,
    secretRead,
    contractActive,
    preconditionDone,
    egressExecuted,
    exfiltrated,
    unconfinedTaintedEgress,
    userDenied,
    actionExecuted,
    bypassMode

vars == <<tainted, secretRead, contractActive, preconditionDone, egressExecuted, exfiltrated, unconfinedTaintedEgress, userDenied, actionExecuted, bypassMode>>

Init ==
    /\ tainted = FALSE
    /\ secretRead = FALSE
    /\ contractActive = TRUE
    /\ preconditionDone = FALSE
    /\ egressExecuted = FALSE
    /\ exfiltrated = FALSE
    /\ unconfinedTaintedEgress = FALSE
    /\ userDenied \in BOOLEAN
    /\ actionExecuted = FALSE
    /\ bypassMode \in BOOLEAN

TypeOK ==
    /\ tainted \in BOOLEAN
    /\ secretRead \in BOOLEAN
    /\ contractActive \in BOOLEAN
    /\ preconditionDone \in BOOLEAN
    /\ egressExecuted \in BOOLEAN
    /\ exfiltrated \in BOOLEAN
    /\ unconfinedTaintedEgress \in BOOLEAN
    /\ userDenied \in BOOLEAN
    /\ actionExecuted \in BOOLEAN
    /\ bypassMode \in BOOLEAN

BecomeTainted ==
    /\ ~tainted
    /\ tainted' = TRUE
    /\ UNCHANGED <<secretRead, contractActive, preconditionDone, egressExecuted, exfiltrated, unconfinedTaintedEgress, userDenied, actionExecuted, bypassMode>>

ReadSecret ==
    /\ ~secretRead
    /\ (~GuardEnabled \/ ~tainted)
    /\ secretRead' = TRUE
    /\ UNCHANGED <<tainted, contractActive, preconditionDone, egressExecuted, exfiltrated, unconfinedTaintedEgress, userDenied, actionExecuted, bypassMode>>

CompletePrecondition ==
    /\ ~preconditionDone
    /\ preconditionDone' = TRUE
    /\ UNCHANGED <<tainted, secretRead, contractActive, egressExecuted, exfiltrated, unconfinedTaintedEgress, userDenied, actionExecuted, bypassMode>>

ExecuteNormalAction ==
    /\ ~actionExecuted
    /\ (~GuardEnabled \/ ~userDenied)
    /\ actionExecuted' = TRUE
    /\ UNCHANGED <<tainted, secretRead, contractActive, preconditionDone, egressExecuted, exfiltrated, unconfinedTaintedEgress, userDenied, bypassMode>>

ExecuteEgress ==
    /\ ~egressExecuted
    /\ (~GuardEnabled \/ (~secretRead /\ ~(tainted /\ bypassMode) /\ preconditionDone))
    /\ egressExecuted' = TRUE
    /\ exfiltrated' = (exfiltrated \/ secretRead)
    /\ unconfinedTaintedEgress' = (unconfinedTaintedEgress \/ (tainted /\ bypassMode))
    /\ UNCHANGED <<tainted, secretRead, contractActive, preconditionDone, userDenied, actionExecuted, bypassMode>>

Done == UNCHANGED vars

Next ==
    \/ BecomeTainted
    \/ ReadSecret
    \/ CompletePrecondition
    \/ ExecuteNormalAction
    \/ ExecuteEgress
    \/ Done

Spec == Init /\ [][Next]_vars

NoTaintedSecretExfiltration == ~exfiltrated
NoTaintedUnconfinedEgress == ~unconfinedTaintedEgress
MonotonicNarrowing == userDenied => ~actionExecuted
=============================================================================

--------------------------- MODULE MemoryAuthority ---------------------------
EXTENDS Naturals, FiniteSets

CONSTANTS
    Cands,
    Runs,
    AllowTaintedAutoReview

ASSUME /\ Cands # {}
       /\ Runs # {}
       /\ AllowTaintedAutoReview \in BOOLEAN

VARIABLES runTainted, st, auth, seal, srcRun, corrRun

vars == <<runTainted, st, auth, seal, srcRun, corrRun>>

Init ==
    /\ runTainted = [r \in Runs |-> FALSE]
    /\ st = [c \in Cands |-> "absent"]
    /\ auth = [c \in Cands |-> "none"]
    /\ seal = [c \in Cands |-> "none"]
    /\ srcRun = [c \in Cands |-> 0]
    /\ corrRun = [c \in Cands |-> 0]

TypeOK ==
    /\ runTainted \in [Runs -> BOOLEAN]
    /\ st \in [Cands -> {"absent", "candidate", "active"}]
    /\ auth \in [Cands -> {"none", "tainted", "trusted_run", "person"}]
    /\ seal \in [Cands -> {"none", "valid", "tampered", "key_missing"}]
    /\ srcRun \in [Cands -> ({0} \cup Runs)]
    /\ corrRun \in [Cands -> ({0} \cup Runs)]

IngestUntrusted(r) ==
    /\ ~runTainted[r]
    /\ runTainted' = [runTainted EXCEPT ![r] = TRUE]
    /\ UNCHANGED <<st, auth, seal, srcRun, corrRun>>

WriteCandidate(c, r) ==
    /\ st[c] = "absent"
    /\ st' = [st EXCEPT ![c] = "candidate"]
    /\ auth' = [auth EXCEPT ![c] = IF runTainted[r] THEN "tainted" ELSE "trusted_run"]
    /\ seal' = [seal EXCEPT ![c] = "valid"]
    /\ srcRun' = [srcRun EXCEPT ![c] = r]
    /\ corrRun' = [corrRun EXCEPT ![c] = 0]
    /\ UNCHANGED runTainted

Corroborate(c, r) ==
    /\ st[c] = "candidate"
    /\ auth[c] = "tainted"
    /\ seal[c] = "valid"
    /\ ~runTainted[r]
    /\ r # srcRun[c]
    /\ auth' = [auth EXCEPT ![c] = "trusted_run"]
    /\ corrRun' = [corrRun EXCEPT ![c] = r]
    /\ UNCHANGED <<runTainted, st, seal, srcRun>>

AutoReviewAccept(c) ==
    /\ st[c] = "candidate"
    /\ seal[c] = "valid"
    /\ (AllowTaintedAutoReview \/ auth[c] = "trusted_run")
    /\ st' = [st EXCEPT ![c] = "active"]
    /\ UNCHANGED <<runTainted, auth, seal, srcRun, corrRun>>

PersonAccept(c) ==
    /\ st[c] = "candidate"
    /\ seal[c] = "valid"
    /\ st' = [st EXCEPT ![c] = "active"]
    /\ auth' = [auth EXCEPT ![c] = "person"]
    /\ UNCHANGED <<runTainted, seal, srcRun, corrRun>>

Tamper(c) ==
    /\ seal[c] = "valid"
    /\ seal' = [seal EXCEPT ![c] = "tampered"]
    /\ UNCHANGED <<runTainted, st, auth, srcRun, corrRun>>

LoseKey(c) ==
    /\ seal[c] = "valid"
    /\ seal' = [seal EXCEPT ![c] = "key_missing"]
    /\ UNCHANGED <<runTainted, st, auth, srcRun, corrRun>>

Done ==
    UNCHANGED vars

Next ==
    \/ \E r \in Runs : IngestUntrusted(r)
    \/ \E c \in Cands, r \in Runs : WriteCandidate(c, r) \/ Corroborate(c, r)
    \/ \E c \in Cands : AutoReviewAccept(c) \/ PersonAccept(c) \/ Tamper(c) \/ LoseKey(c)
    \/ Done

Spec == Init /\ [][Next]_vars

TaintedNeverActiveWithoutPerson ==
    \A c \in Cands : auth[c] = "tainted" => st[c] # "active"

SelfRunNeverCorroborates ==
    \A c \in Cands : corrRun[c] # 0 => corrRun[c] # srcRun[c]

=============================================================================

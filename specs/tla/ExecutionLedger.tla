--------------------------- MODULE ExecutionLedger ---------------------------
EXTENDS Naturals

CONSTANTS
    MaxEntries,
    IgnoreTamper

ASSUME /\ MaxEntries \in Nat \ {0}
       /\ IgnoreTamper \in BOOLEAN

VARIABLES mutSeq, passedMutSeq, hasPass, seal, status, sealAtComplete, reflected, sealAtReflect

vars == <<mutSeq, passedMutSeq, hasPass, seal, status, sealAtComplete, reflected, sealAtReflect>>

Init ==
    /\ mutSeq = 0
    /\ passedMutSeq = 0
    /\ hasPass = FALSE
    /\ seal = "empty"
    /\ status = "running"
    /\ sealAtComplete = "empty"
    /\ reflected = FALSE
    /\ sealAtReflect = "empty"

TypeOK ==
    /\ mutSeq \in 0..MaxEntries
    /\ passedMutSeq \in 0..MaxEntries
    /\ hasPass \in BOOLEAN
    /\ seal \in {"empty", "valid", "tampered", "key_missing"}
    /\ status \in {"running", "completed", "stopped"}
    /\ sealAtComplete \in {"empty", "valid", "tampered", "key_missing"}
    /\ reflected \in BOOLEAN
    /\ sealAtReflect \in {"empty", "valid", "tampered", "key_missing"}

Mutate ==
    /\ status = "running"
    /\ mutSeq < MaxEntries
    /\ mutSeq' = mutSeq + 1
    /\ seal' = IF seal = "empty" THEN "valid" ELSE seal
    /\ UNCHANGED <<passedMutSeq, hasPass, status, sealAtComplete, reflected, sealAtReflect>>

VerifyPass ==
    /\ status = "running"
    /\ passedMutSeq' = mutSeq
    /\ hasPass' = TRUE
    /\ seal' = IF seal = "empty" THEN "valid" ELSE seal
    /\ UNCHANGED <<mutSeq, status, sealAtComplete, reflected, sealAtReflect>>

TamperLedger ==
    /\ seal \in {"empty", "valid"}
    /\ seal' = "tampered"
    /\ UNCHANGED <<mutSeq, passedMutSeq, hasPass, status, sealAtComplete, reflected, sealAtReflect>>

LoseLedgerKey ==
    /\ seal = "valid"
    /\ seal' = "key_missing"
    /\ UNCHANGED <<mutSeq, passedMutSeq, hasPass, status, sealAtComplete, reflected, sealAtReflect>>

CompleteRun ==
    /\ status = "running"
    /\ hasPass
    /\ passedMutSeq = mutSeq
    /\ (IgnoreTamper \/ seal \in {"empty", "valid"})
    /\ status' = "completed"
    /\ sealAtComplete' = seal
    /\ UNCHANGED <<mutSeq, passedMutSeq, hasPass, seal, reflected, sealAtReflect>>

StopRun ==
    /\ status = "running"
    /\ status' = "stopped"
    /\ UNCHANGED <<mutSeq, passedMutSeq, hasPass, seal, sealAtComplete, reflected, sealAtReflect>>

Reflect ==
    /\ status = "completed"
    /\ ~reflected
    /\ (IgnoreTamper \/ seal \in {"empty", "valid"})
    /\ reflected' = TRUE
    /\ sealAtReflect' = seal
    /\ UNCHANGED <<mutSeq, passedMutSeq, hasPass, seal, status, sealAtComplete>>

Done ==
    UNCHANGED vars

Next ==
    \/ Mutate
    \/ VerifyPass
    \/ TamperLedger
    \/ LoseLedgerKey
    \/ CompleteRun
    \/ StopRun
    \/ Reflect
    \/ Done

Spec == Init /\ [][Next]_vars

CompletionRequiresValidLedger ==
    status = "completed" => (sealAtComplete \in {"empty", "valid"} /\ hasPass /\ passedMutSeq = mutSeq)

ReflectionFailClosed ==
    reflected => (sealAtReflect \in {"empty", "valid"} /\ status = "completed")

=============================================================================

---------------------------- MODULE RunLock ----------------------------
EXTENDS Naturals, FiniteSets

CONSTANTS Lights, Heavies, Waiters, MaxAttempts, Nested, Patient, Variant

ASSUME Variant \in {"correct", "crashKeeps", "orphan", "unboundedWait", "clockArrival", "staleWaiterIsLive", "noQueueCheck"}
ASSUME Waiters \subseteq Heavies
ASSUME MaxAttempts \in Nat
ASSUME Nested \in BOOLEAN
ASSUME Patient \in BOOLEAN
ASSUME Lights \cap Heavies = {}

Procs == Lights \union Heavies
None == "none"
Alive == {"idle", "queued", "running"}
Phases == Alive \union {"refused", "gaveUp", "done", "dead"}
Needs == {"light", "heavy"}
Inf == Cardinality(Procs) + 2

VARIABLES pc, heavyHeld, lightFile, blame, attempts, ran, kpc, kneed,
          next, arr, waiting, waitFile, snap, overtakeH, deadBlamed

WaitVars == <<next, arr, waiting, waitFile, snap, overtakeH, deadBlamed>>

vars == <<pc, heavyHeld, lightFile, blame, attempts, ran, kpc, kneed, WaitVars>>

TypeOK ==
    /\ pc \in [Procs -> Phases]
    /\ heavyHeld \in Heavies \union {None}
    /\ lightFile \in [Lights -> BOOLEAN]
    /\ blame \in [Procs -> SUBSET Heavies]
    /\ attempts \in [Procs -> 0..MaxAttempts]
    /\ ran \in [Procs -> BOOLEAN]
    /\ kpc \in [Procs -> {"none", "running", "refused", "done", "dead"}]
    /\ kneed \in [Procs -> Needs \union {None}]
    /\ next \in 1..Inf
    /\ arr \in [Procs -> 0..Inf]
    /\ waiting \in [Procs -> BOOLEAN]
    /\ waitFile \in [Procs -> BOOLEAN]
    /\ snap \in [Procs -> SUBSET Heavies]
    /\ overtakeH \in BOOLEAN
    /\ deadBlamed \in [Procs -> BOOLEAN]

Init ==
    /\ pc = [p \in Procs |-> "idle"]
    /\ heavyHeld = None
    /\ lightFile = [l \in Lights |-> FALSE]
    /\ blame = [p \in Procs |-> {}]
    /\ attempts = [p \in Procs |-> 0]
    /\ ran = [p \in Procs |-> FALSE]
    /\ kpc = [p \in Procs |-> "none"]
    /\ kneed = [p \in Procs |-> None]
    /\ next = 1
    /\ arr = [p \in Procs |-> 0]
    /\ waiting = [p \in Procs |-> FALSE]
    /\ waitFile = [p \in Procs |-> FALSE]
    /\ snap = [p \in Procs |-> {}]
    /\ overtakeH = FALSE
    /\ deadBlamed = [p \in Procs |-> FALSE]

ArrOf(p) == IF arr[p] = 0 THEN Inf ELSE arr[p]

Seen(q) == IF Variant = "staleWaiterIsLive" THEN waitFile[q] ELSE waiting[q]

Earlier(p, classes) == {q \in classes \ {p} : Seen(q) /\ ArrOf(q) < ArrOf(p)}

Queued(q) == arr[q] # 0 /\ pc[q] \in (Alive \union {"refused"}) \ {"running"}

Before(p, classes) == {q \in classes \ {p} : Queued(q) /\ ArrOf(q) < ArrOf(p)}

Met == [q \in Procs |-> waitFile[q] /\ (waiting[q] \/ Variant = "staleWaiterIsLive")]

Released(p) == /\ waiting' = [waiting EXCEPT ![p] = FALSE]
               /\ waitFile' = [waitFile EXCEPT ![p] = FALSE]

LClaimOwn(l) ==
    /\ pc[l] = "idle"
    /\ pc' = [pc EXCEPT ![l] = "running"]
    /\ ran' = [ran EXCEPT ![l] = TRUE]
    /\ lightFile' = [lightFile EXCEPT ![l] = TRUE]
    /\ UNCHANGED <<heavyHeld, blame, attempts, kpc, kneed, WaitVars>>

LEnd(l) ==
    /\ pc[l] = "running"
    /\ kpc[l] # "running"
    /\ pc' = [pc EXCEPT ![l] = "done"]
    /\ lightFile' = [lightFile EXCEPT ![l] = FALSE]
    /\ UNCHANGED <<heavyHeld, blame, attempts, ran, kpc, kneed, WaitVars>>

HCheckQueue(h) ==
    /\ pc[h] = "idle"
    /\ waitFile' = Met
    /\ IF Earlier(h, Heavies) # {} /\ Variant # "noQueueCheck"
          THEN /\ pc' = [pc EXCEPT ![h] = "refused"]
               /\ blame' = [blame EXCEPT ![h] = Earlier(h, Heavies)]
               /\ deadBlamed' = [deadBlamed EXCEPT ![h] = \E q \in Earlier(h, Heavies) : pc[q] = "dead"]
               /\ UNCHANGED snap
          ELSE /\ pc' = [pc EXCEPT ![h] = "queued"]
               /\ snap' = [snap EXCEPT ![h] = Before(h, Heavies)]
               /\ UNCHANGED <<blame, deadBlamed>>
    /\ UNCHANGED <<heavyHeld, lightFile, attempts, ran, kpc, kneed, next, arr, waiting, overtakeH>>

HClaimHeavy(h) ==
    /\ pc[h] = "queued"
    /\ IF heavyHeld = None
          THEN /\ heavyHeld' = h
               /\ pc' = [pc EXCEPT ![h] = "running"]
               /\ ran' = [ran EXCEPT ![h] = TRUE]
               /\ overtakeH' = (overtakeH \/ \E q \in snap[h] : Queued(q))
               /\ Released(h)
               /\ UNCHANGED blame
          ELSE /\ pc' = [pc EXCEPT ![h] = "refused"]
               /\ blame' = [blame EXCEPT ![h] = {heavyHeld}]
               /\ UNCHANGED <<heavyHeld, ran, overtakeH, waiting, waitFile>>
    /\ UNCHANGED <<lightFile, attempts, kpc, kneed, next, arr, snap, deadBlamed>>

HRemoveLeftover(h, l) ==
    /\ pc[h] = "queued"
    /\ lightFile[l]
    /\ pc[l] = "dead"
    /\ lightFile' = [lightFile EXCEPT ![l] = FALSE]
    /\ UNCHANGED <<pc, heavyHeld, blame, attempts, ran, kpc, kneed, WaitVars>>

HEnd(h) ==
    /\ pc[h] = "running"
    /\ kpc[h] # "running"
    /\ heavyHeld' = None
    /\ pc' = [pc EXCEPT ![h] = "done"]
    /\ UNCHANGED <<lightFile, blame, attempts, ran, kpc, kneed, WaitVars>>

KSpawn(p, c) ==
    /\ Nested
    /\ pc[p] = "running"
    /\ kpc[p] = "none"
    /\ kneed' = [kneed EXCEPT ![p] = c]
    /\ kpc' = [kpc EXCEPT ![p] = IF p \in Heavies \/ c = "light" THEN "running" ELSE "refused"]
    /\ UNCHANGED <<pc, heavyHeld, lightFile, blame, attempts, ran, WaitVars>>

KEnd(p) ==
    /\ kpc[p] = "running"
    /\ kpc' = [kpc EXCEPT ![p] = "done"]
    /\ UNCHANGED <<pc, heavyHeld, lightFile, blame, attempts, ran, kneed, WaitVars>>

KCrash(p) ==
    /\ kpc[p] = "running"
    /\ kpc' = [kpc EXCEPT ![p] = "dead"]
    /\ UNCHANGED <<pc, heavyHeld, lightFile, blame, attempts, ran, kneed, WaitVars>>

Crash(p) ==
    /\ pc[p] \in Alive
    /\ (Variant = "orphan" \/ kpc[p] # "running")
    /\ pc' = [pc EXCEPT ![p] = "dead"]
    /\ heavyHeld' = IF heavyHeld = p /\ Variant # "crashKeeps" THEN None ELSE heavyHeld
    /\ waiting' = IF Variant # "crashKeeps" THEN [waiting EXCEPT ![p] = FALSE] ELSE waiting
    /\ UNCHANGED <<lightFile, blame, attempts, ran, kpc, kneed, next, arr, waitFile, snap, overtakeH, deadBlamed>>

Record(p) ==
    /\ pc[p] = "refused"
    /\ p \in Waiters
    /\ arr[p] = 0
    /\ (Patient \/ Variant = "unboundedWait" \/ MaxAttempts > 0)
    /\ \E n \in (IF Variant = "clockArrival" THEN {next - 1, next} \cap (1..Inf) ELSE {next}) :
          /\ arr' = [arr EXCEPT ![p] = n]
          /\ next' = IF next < Inf THEN next + 1 ELSE next
    /\ waiting' = [waiting EXCEPT ![p] = TRUE]
    /\ waitFile' = [waitFile EXCEPT ![p] = TRUE]
    /\ UNCHANGED <<pc, heavyHeld, lightFile, blame, attempts, ran, kpc, kneed, snap, overtakeH, deadBlamed>>

Retry(p) ==
    /\ pc[p] = "refused"
    /\ p \in Waiters
    /\ arr[p] # 0
    /\ (Patient \/ Variant = "unboundedWait" \/ attempts[p] < MaxAttempts)
    /\ pc' = [pc EXCEPT ![p] = "idle"]
    /\ attempts' = [attempts EXCEPT ![p] = IF Patient \/ Variant = "unboundedWait" THEN @ ELSE @ + 1]
    /\ blame' = [blame EXCEPT ![p] = {}]
    /\ UNCHANGED <<heavyHeld, lightFile, ran, kpc, kneed, WaitVars>>

GiveUp(p) ==
    /\ pc[p] = "refused"
    /\ p \in Waiters
    /\ ~Patient
    /\ Variant # "unboundedWait"
    /\ attempts[p] = MaxAttempts
    /\ (arr[p] # 0 \/ MaxAttempts = 0)
    /\ pc' = [pc EXCEPT ![p] = "gaveUp"]
    /\ Released(p)
    /\ UNCHANGED <<heavyHeld, lightFile, blame, attempts, ran, kpc, kneed, next, arr, snap, overtakeH, deadBlamed>>

LStep(l) == LClaimOwn(l) \/ LEnd(l)

HStep(h) == HCheckQueue(h) \/ HClaimHeavy(h) \/ HEnd(h) \/ (\E l \in Lights : HRemoveLeftover(h, l))

PStep(p) == Crash(p) \/ Record(p) \/ Retry(p) \/ GiveUp(p) \/ KEnd(p) \/ KCrash(p) \/ (\E c \in Needs : KSpawn(p, c))

Final(p) == pc[p] \in {"done", "dead", "gaveUp"} \/ (pc[p] = "refused" /\ p \notin Waiters)

Done == \A p \in Procs : Final(p) /\ kpc[p] # "running"

Terminated == Done /\ UNCHANGED vars

Next ==
    \/ \E l \in Lights : LStep(l)
    \/ \E h \in Heavies : HStep(h)
    \/ \E p \in Procs : PStep(p)
    \/ Terminated

Spec == Init /\ [][Next]_vars

FairSpec == Spec /\ WF_vars(Next)

ProgressStep(p) ==
    \/ (p \in Lights /\ LStep(p))
    \/ (p \in Heavies /\ HStep(p))
    \/ Record(p) \/ Retry(p) \/ KEnd(p)

QueueSpec == Spec /\ \A p \in Procs : WF_vars(ProgressStep(p))

HeavyAlone == \A h1, h2 \in Heavies : (pc[h1] = "running" /\ pc[h2] = "running") => h1 = h2

HeavyActive == {p \in Procs : (p \in Heavies /\ pc[p] = "running") \/ (kpc[p] = "running" /\ kneed[p] = "heavy")}

HeavyAloneIncludingChildren == \A p, q \in HeavyActive : p = q

LightNeverHeldBack ==
    \A l \in Lights : /\ pc[l] \in {"idle", "running", "done", "dead"}
                      /\ arr[l] = 0
                      /\ ~waiting[l]
                      /\ ~waitFile[l]
                      /\ attempts[l] = 0

NestedHeavyUnderLightRefused == \A l \in Lights : kneed[l] = "heavy" => kpc[l] = "refused"

NoLightBesideHeavy == \A l \in Lights, h \in Heavies : ~(pc[l] = "running" /\ pc[h] = "running")

NoLightBesideWaiter == \A l \in Lights, h \in Heavies : ~(pc[l] = "running" /\ waiting[h])

LiveLightFileKept == \A l \in Lights : pc[l] = "running" => lightFile[l]

LightFileOnlyOfHolder == \A l \in Lights : lightFile[l] => pc[l] \in {"running", "dead"}

LightsExclusive == \A l1, l2 \in Lights : (pc[l1] = "running" /\ pc[l2] = "running") => l1 = l2

RefusedHasCause == \A p \in Procs : pc[p] \in {"refused", "gaveUp"} => blame[p] # {}

RefusedStartedNothing == \A p \in Procs : pc[p] \in {"refused", "gaveUp"} => ~ran[p]

DeadHoldsNothing == \A p \in Procs : pc[p] = "dead" => heavyHeld # p /\ ~waiting[p]

WaitBounded == \A p \in Procs : attempts[p] <= (IF p \in Waiters THEN MaxAttempts ELSE 0)

ChildRunsUnderHolder == \A p \in Procs : kpc[p] = "running" => pc[p] = "running"

ChildRefusedOnlyUnderLight == \A p \in Procs : kpc[p] = "refused" => (p \in Lights /\ kneed[p] = "heavy")

NoChildRefused == \A p \in Procs : kpc[p] # "refused"

ArrivalUnique == \A p, q \in Procs : (p # q /\ arr[p] # 0 /\ arr[q] # 0) => arr[p] # arr[q]

HeavyInOrder == ~overtakeH

QueueNoLivelock == \A h \in Heavies : (heavyHeld = h /\ arr[h] # 0) => \A q \in Procs \ {h} : ~(waiting[q] /\ arr[q] < arr[h])

NoDeadWaiterBlocks == \A p \in Procs : ~deadBlamed[p]

WaiterReleased == \A p \in Procs : pc[p] \in {"running", "done", "gaveUp"} => ~waiting[p] /\ ~waitFile[p]

WaiterFileOnlyOfDead == \A p \in Procs : (waitFile[p] /\ ~waiting[p]) => pc[p] = "dead"

NoStarvation == \A p \in Waiters : (arr[p] # 0) ~> (pc[p] \in {"running", "done", "dead"})

WaiterRuns == \A h \in Waiters : <>(pc[h] \in {"running", "done", "dead"})

LightRuns == \A l \in Lights : <>(pc[l] \in {"running", "done", "dead"})

RetryNeverRuns == \A p \in Procs : attempts[p] > 0 => pc[p] # "running"

Termination == <>Done
=============================================================================

------------------------- MODULE ScrollbackLiveRegion -------------------------
EXTENDS Naturals, FiniteSets

CONSTANTS R, Heights,
          Capped, HoldBlock, GuardAway, KeepWait, GuardWait, GuardEntry,
          WaitOnHeight, WaitOnWithdraw, GuardHandoverEntry, GuardHandoverPlan

OtherRows == 1

Slots == 1..R
RowStates == {"none", "open", "block", "final"}
HistStates == {"no", "cur", "stale", "dup"}
Waits == {"idle", "w0", "w1", "ready"}
PlanStates == {"none", "open", "final"}

VARIABLES st, fence, ans, off, hist, wait, alt, lent, h, pst, phist, head, ppos

vars == <<st, fence, ans, off, hist, wait, alt, lent, h, pst, phist, head, ppos>>

TypeOK ==
    /\ st \in [Slots -> RowStates]
    /\ fence \in BOOLEAN
    /\ ans \in 1..(R + 1)
    /\ off \in 0..R
    /\ hist \in [Slots -> HistStates]
    /\ wait \in Waits
    /\ alt \in BOOLEAN
    /\ lent \in BOOLEAN
    /\ h \in Heights
    /\ pst \in PlanStates
    /\ phist \in HistStates
    /\ head \in [Slots -> BOOLEAN]
    /\ ppos \in 1..(R + 1)

Used == {r \in Slots : st[r] # "none"}
NextFree == Cardinality(Used) + 1
AnswerRows == {r \in Slots : r >= ans /\ st[r] # "none"}
OpenRows == {r \in Slots : st[r] = "open"}
Ours == ~alt /\ ~lent
Budget == h - 1 - OtherRows
TooSmall == Budget < 1
PlanLive == pst # "none" /\ phist = "no"
LiveCount == Cardinality({r \in Slots : r > off /\ st[r] # "none"}) + (IF PlanLive THEN 1 ELSE 0)
Shown == IF LiveCount <= Budget \/ ~Capped THEN LiveCount ELSE Budget
Region ==
    IF TooSmall THEN 1
    ELSE IF wait # "idle" THEN 0
    ELSE OtherRows + Shown
Handable(r) == st[r] = "final" \/ (~HoldBlock /\ st[r] = "block")
Partly ==
    /\ off >= 1
    /\ \/ off < R /\ st[off + 1] # "none" /\ ~head[off + 1]
       \/ off >= ans
Heads == {r \in 1..off : head[r]}
EntryStart == IF Heads = {} THEN 1 ELSE CHOOSE r \in Heads : \A q \in Heads : q <= r
PlanWaiting == pst = "final" /\ phist = "no"
PlanBehind == PlanLive /\ off >= ppos
Recorded ==
    IF PlanBehind THEN ppos - 1
    ELSE IF Partly THEN EntryStart - 1
    ELSE off
Rewrap(x) == IF x \in {"cur", "stale"} THEN "stale" ELSE x
NextWait == IF wait \in {"w0", "w1"} /\ KeepWait THEN wait ELSE "w0"

Init ==
    /\ st = [r \in Slots |-> "none"]
    /\ fence = FALSE
    /\ ans = 1
    /\ off = 0
    /\ hist = [r \in Slots |-> "no"]
    /\ wait = "idle"
    /\ alt = FALSE
    /\ lent = FALSE
    /\ h \in Heights
    /\ pst = "none"
    /\ phist = "no"
    /\ head = [r \in Slots |-> FALSE]
    /\ ppos = 1

Append ==
    /\ NextFree <= R
    /\ st' = [st EXCEPT ![NextFree] = "open"]
    /\ head' = [head EXCEPT ![NextFree] = (NextFree = ans)]
    /\ UNCHANGED <<fence, ans, off, hist, wait, alt, lent, h, pst, phist, ppos>>

FinalizeRow ==
    /\ OpenRows # {}
    /\ LET r == CHOOSE x \in OpenRows : \A q \in OpenRows : x <= q
       IN st' = [st EXCEPT ![r] = IF fence THEN "block" ELSE "final"]
    /\ UNCHANGED <<fence, ans, off, hist, wait, alt, lent, h, pst, phist, head, ppos>>

OpenFence ==
    /\ ~fence
    /\ OpenRows # {}
    /\ fence' = TRUE
    /\ UNCHANGED <<st, ans, off, hist, wait, alt, lent, h, pst, phist, head, ppos>>

CloseFence ==
    /\ fence
    /\ st' = [r \in Slots |-> IF st[r] = "block" THEN "final" ELSE st[r]]
    /\ fence' = FALSE
    /\ UNCHANGED <<ans, off, hist, wait, alt, lent, h, pst, phist, head, ppos>>

CloseAnswer ==
    /\ AnswerRows # {}
    /\ st' = [r \in Slots |-> IF st[r] \in {"open", "block"} THEN "final" ELSE st[r]]
    /\ fence' = FALSE
    /\ ans' = NextFree
    /\ UNCHANGED <<off, hist, wait, alt, lent, h, pst, phist, head, ppos>>

Withdraw ==
    /\ AnswerRows # {}
    /\ st' = [r \in Slots |-> IF r >= ans THEN "none" ELSE st[r]]
    /\ head' = [r \in Slots |-> IF r >= ans THEN FALSE ELSE head[r]]
    /\ fence' = FALSE
    /\ IF off >= ans
       THEN /\ off' = ans - 1
            /\ hist' = [r \in Slots |-> IF r >= ans /\ r <= off THEN "stale" ELSE hist[r]]
            /\ wait' = IF WaitOnWithdraw THEN NextWait ELSE wait
       ELSE UNCHANGED <<off, hist, wait>>
    /\ UNCHANGED <<ans, alt, lent, h, pst, phist, ppos>>

PlanOpen ==
    /\ pst = "none"
    /\ AnswerRows = {}
    /\ pst' = "open"
    /\ ppos' = ans
    /\ UNCHANGED <<st, fence, ans, off, hist, wait, alt, lent, h, phist, head>>

PlanSettle ==
    /\ pst = "open"
    /\ pst' = "final"
    /\ UNCHANGED <<st, fence, ans, off, hist, wait, alt, lent, h, phist, head, ppos>>

Hand ==
    /\ Ours \/ ~GuardAway
    /\ wait = "idle" \/ ~GuardWait
    /\ ~TooSmall
    /\ off < R
    /\ Handable(off + 1)
    /\ ~(PlanWaiting /\ off + 1 >= ppos /\ ~Partly)
    /\ hist' = [hist EXCEPT ![off + 1] = IF @ = "no" THEN "cur" ELSE "dup"]
    /\ off' = off + 1
    /\ UNCHANGED <<st, fence, ans, wait, alt, lent, h, pst, phist, head, ppos>>

HandP ==
    /\ Ours \/ ~GuardAway
    /\ wait = "idle" \/ ~GuardWait
    /\ ~TooSmall
    /\ PlanWaiting
    /\ off >= ppos - 1
    /\ ~Partly \/ ~GuardEntry
    /\ phist' = "cur"
    /\ UNCHANGED <<st, fence, ans, off, hist, wait, alt, lent, h, pst, head, ppos>>

Handover ==
    /\ Ours
    /\ wait = "idle"
    /\ ~Partly \/ ~GuardHandoverEntry
    /\ ~PlanBehind \/ ~GuardHandoverPlan
    /\ off' = Recorded
    /\ UNCHANGED <<st, fence, ans, hist, wait, alt, lent, h, pst, phist, head, ppos>>

Tick ==
    /\ wait \in {"w0", "w1"}
    /\ wait' = IF wait = "w0" THEN "w1" ELSE "ready"
    /\ UNCHANGED <<st, fence, ans, off, hist, alt, lent, h, pst, phist, head, ppos>>

StartReprint ==
    /\ wait = "ready"
    /\ Ours \/ ~GuardAway
    /\ ~TooSmall
    /\ hist' = [r \in Slots |-> "no"]
    /\ phist' = "no"
    /\ off' = 0
    /\ wait' = "idle"
    /\ UNCHANGED <<st, fence, ans, alt, lent, h, pst, head, ppos>>

WidthChange ==
    /\ hist' = [r \in Slots |-> Rewrap(hist[r])]
    /\ phist' = Rewrap(phist)
    /\ wait' = NextWait
    /\ UNCHANGED <<st, fence, ans, off, alt, lent, h, pst, head, ppos>>

SetHeight ==
    /\ \E x \in Heights \ {h} : h' = x
    /\ hist' = [r \in Slots |-> Rewrap(hist[r])]
    /\ phist' = Rewrap(phist)
    /\ wait' = IF WaitOnHeight THEN NextWait ELSE wait
    /\ UNCHANGED <<st, fence, ans, off, alt, lent, pst, head, ppos>>

OpenAlt ==
    /\ ~alt
    /\ ~lent
    /\ alt' = TRUE
    /\ UNCHANGED <<st, fence, ans, off, hist, wait, lent, h, pst, phist, head, ppos>>

CloseAlt ==
    /\ alt
    /\ ~lent
    /\ alt' = FALSE
    /\ UNCHANGED <<st, fence, ans, off, hist, wait, lent, h, pst, phist, head, ppos>>

Lend ==
    /\ ~lent
    /\ lent' = TRUE
    /\ UNCHANGED <<st, fence, ans, off, hist, wait, alt, h, pst, phist, head, ppos>>

Return ==
    /\ lent
    /\ lent' = FALSE
    /\ UNCHANGED <<st, fence, ans, off, hist, wait, alt, h, pst, phist, head, ppos>>

Next ==
    \/ Append
    \/ FinalizeRow
    \/ OpenFence
    \/ CloseFence
    \/ CloseAnswer
    \/ Withdraw
    \/ PlanOpen
    \/ PlanSettle
    \/ Hand
    \/ HandP
    \/ Handover
    \/ Tick
    \/ StartReprint
    \/ WidthChange
    \/ SetHeight
    \/ OpenAlt
    \/ CloseAlt
    \/ Lend
    \/ Return

Fairness == WF_vars(Hand) /\ WF_vars(HandP) /\ WF_vars(Tick) /\ WF_vars(StartReprint)

Spec == Init /\ [][Next]_vars /\ Fairness

RegionFits == (Ours /\ ~TooSmall) => Region <= h - 1

HandedFinal == \A r \in 1..off : st[r] = "final"

PlanHandedFinal == phist # "no" => pst = "final"

NoDup == phist # "dup" /\ \A r \in Slots : hist[r] # "dup"

HandedNeverLive ==
    \A r \in Slots :
        r > off => (hist[r] \in {"no", "stale"} /\ (hist[r] = "stale" => wait # "idle"))

ReprintComplete ==
    wait = "idle" =>
        /\ phist \in {"no", "cur"}
        /\ \A r \in Slots :
            /\ r <= off => hist[r] = "cur"
            /\ r > off => hist[r] = "no"

HandInOrderStep ==
    \A r \in Slots :
        (hist[r] = "no" /\ hist'[r] # "no") => \A q \in 1..(r - 1) : hist'[q] # "no"

NothingWhileAwayStep ==
    ~Ours =>
        /\ off' <= off
        /\ phist' \in {phist, "stale"}
        /\ \A r \in Slots : hist'[r] \in {hist[r], "stale"}

ReprintOnlyAfterWaitStep ==
    ((phist # "no" /\ phist' = "no") \/ \E r \in Slots : hist[r] # "no" /\ hist'[r] = "no") => wait = "ready"

NothingWrittenInWaitStep ==
    (wait # "idle" /\ wait' # "idle") =>
        /\ phist' \in {phist, "stale"}
        /\ \A r \in Slots : hist'[r] \in {hist[r], "stale"}

EntryNotSplitStep == (phist = "no" /\ phist' # "no") => ~Partly

HandInOrder == [][HandInOrderStep]_vars

NothingWhileAway == [][NothingWhileAwayStep]_vars

ReprintOnlyAfterWait == [][ReprintOnlyAfterWaitStep]_vars

NothingWrittenInWait == [][NothingWrittenInWaitStep]_vars

EntryNotSplit == [][EntryNotSplitStep]_vars

QuietStep == ~WidthChange /\ h' = h /\ ~(Withdraw /\ off >= ans)

Settles == <>[](Ours /\ ~TooSmall) /\ <>[][QuietStep]_vars

WaitBounded == (wait \in {"w0", "w1"}) ~> (wait \in {"ready", "idle"})

ReprintDone == Settles => ((wait # "idle") ~> (wait = "idle"))

FinalRowsCurrent == Settles => \A r \in Slots : (st[r] = "final") ~> (hist[r] = "cur" \/ st[r] = "none")

PlanEventuallyHanded == Settles => ((pst = "final") ~> (phist = "cur" \/ []Partly))

=============================================================================

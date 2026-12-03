--------------------------- MODULE TerminalHost ---------------------------
EXTENDS Naturals, FiniteSets, TLC

CONSTANTS Conns, NReq, NSlots, Count, Pump, StopRefusal, StartOrder, ExitFlush, Successor, EmulatorFirst, SnapshotWait, ScriptName

ASSUME SnapshotWait \in BOOLEAN
ASSUME ScriptName \in {"none", "heldQueue"}
ASSUME ScriptName = "heldQueue" => Cardinality(Conns) = 2 /\ NReq = 3 /\ NSlots >= 1
ASSUME Count \in {"all", "helloOnly"}
ASSUME Pump \in {"after", "inline"}
ASSUME StopRefusal \in {"refuse", "none"}
ASSUME StartOrder \in {"startedFirst", "free"}
ASSUME ExitFlush \in {"flush", "none"}
ASSUME Successor \in {"afterTeardown", "beforeTeardown"}
ASSUME EmulatorFirst \in BOOLEAN
ASSUME NReq \in Nat \ {0}
ASSUME NSlots \in Nat \ {0}

Slots == 1..NSlots
Reqs == 1..NReq
NoAtt == <<0, "none">>
Open == {"pending", "checking", "greeted"}
Alive == {"starting", "live", "closing", "unheld", "retiring"}
Exiting == {"exitEmpty", "exitStop"}
EndQ == {"endT", "endS", "outEndT", "outEndS"}
Ends == {"endT", "endS", "endSlow", "badAfterEnd"}
QueuedTags == {"qCreate", "qStop", "qInput", "qClose", "qAttach"}
WaitTags == {"creator", "successor", "closer", "attaching"}
QueuedKinds == ({"qCreate", "qStop", "qInput"} \X {0}) \cup ({"qClose", "qAttach"} \X Slots)
Status == ({"unsent", "answered", "dup", "noAnswer", "attaching"} \X {0})
          \cup QueuedKinds
          \cup ({"creator", "successor", "closer"} \X Slots)
Outcomes == IF EmulatorFirst THEN {"ok", "fail"} ELSE {"ok", "fail", "emuFail"}

Opener == CHOOSE c \in Conns : TRUE

HeldQueueScript(c) ==
    IF c = Opener
    THEN <<<<"qCreate", 0>>, <<"qClose", 1>>, <<"qCreate", 0>>>>
    ELSE <<<<"qAttach", 1>>, <<"qInput", 0>>, <<"qCreate", 0>>>>

SendKinds(c, i) ==
    IF ScriptName = "heldQueue"
    THEN {HeldQueueScript(c)[i]}
    ELSE QueuedKinds

Min(S) == CHOOSE x \in S : \A y \in S : x <= y

VARIABLES proc, listener, firstBound, conn, hold, released, req, att, pq, wire, unsent, owed, slot, rs, bySession, ctrl, over

vars == <<proc, listener, firstBound, conn, hold, released, req, att, pq, wire, unsent, owed, slot, rs, bySession, ctrl, over>>

TypeOK ==
    /\ proc \in {"serving", "stopping", "exitEmpty", "exitStop", "exited"}
    /\ listener \in {"open", "closed"}
    /\ firstBound \in {"armed", "off"}
    /\ conn \in [Conns -> {"unborn", "pending", "checking", "greeted", "closed"}]
    /\ hold \in [Conns -> {"none", "hello", "input"}]
    /\ released \in SUBSET Conns
    /\ req \in [Conns -> [Reqs -> Status]]
    /\ att \in [Conns -> {NoAtt} \cup (Slots \X {"pending", "live"})]
    /\ pq \in [Conns -> {"empty", "out", "endT", "endS", "outEndT", "outEndS"}]
    /\ wire \in [Conns -> {"none", "snap", "out", "endT", "endS", "endSlow", "badFirst", "badAfterEnd"}]
    /\ unsent \in [Conns -> BOOLEAN]
    /\ owed \in [Conns -> BOOLEAN]
    /\ slot \in [Slots -> {"unused", "starting", "live", "closing", "unheld", "retiring", "gone", "ghost"}]
    /\ rs \in [Slots -> {"pending", "started", "ended"}]
    /\ bySession \in 0..NSlots
    /\ ctrl \in [Slots -> Conns \cup {"none"}]
    /\ over \in [Slots -> BOOLEAN]

Init ==
    /\ proc = "serving"
    /\ listener = "open"
    /\ firstBound = "armed"
    /\ conn = [c \in Conns |-> "unborn"]
    /\ hold = [c \in Conns |-> "none"]
    /\ released = {}
    /\ req = [c \in Conns |-> [i \in Reqs |-> <<"unsent", 0>>]]
    /\ att = [c \in Conns |-> NoAtt]
    /\ pq = [c \in Conns |-> "empty"]
    /\ wire = [c \in Conns |-> "none"]
    /\ unsent = [c \in Conns |-> FALSE]
    /\ owed = [c \in Conns |-> FALSE]
    /\ slot = [r \in Slots |-> "unused"]
    /\ rs = [r \in Slots |-> "pending"]
    /\ bySession = 0
    /\ ctrl = [r \in Slots |-> "none"]
    /\ over = [r \in Slots |-> FALSE]

Entry == released = {} /\ proc # "exited"
StopBegan == proc \in {"stopping", "exitStop", "exited"}

AnswerReq(s) == IF s[1] \in QueuedTags \cup WaitTags THEN <<"answered", 0>> ELSE <<"dup", 0>>
AnswerAll(rq, P) == [c \in Conns |-> [i \in Reqs |-> IF <<c, i>> \in P THEN AnswerReq(rq[c][i]) ELSE rq[c][i]]]
Mark(rq, P, s) == [c \in Conns |-> [i \in Reqs |-> IF <<c, i>> \in P THEN s ELSE rq[c][i]]]
WithTag(rq, tag, r) == {p \in Conns \X Reqs : rq[p[1]][p[2]] = <<tag, r>>}
Ans(c, i) == [req EXCEPT ![c][i] = AnswerReq(req[c][i])]

HasQ(c) == \E i \in Reqs : req[c][i][1] \in QueuedTags
FirstQ(c) == CHOOSE i \in Reqs : req[c][i][1] \in QueuedTags /\ \A j \in Reqs : j < i => req[c][j][1] \notin QueuedTags
MoreAfter(c, i) == \E j \in Reqs : j > i /\ req[c][j][1] \in QueuedTags
Rel(c, keep, extra) == released' = (IF keep THEN released ELSE released \ {c}) \cup extra

WireOut(w) == IF w \in {"snap", "out"} THEN "out" ELSE IF w \in Ends THEN "badAfterEnd" ELSE "badFirst"
WireEnd(w, e) == IF w \in {"snap", "out"} THEN e ELSE IF w \in Ends THEN "badAfterEnd" ELSE "badFirst"
WireSnap(w) == IF w = "none" THEN "snap" ELSE "badAfterEnd"
AddEnd(q, e) == IF q = "out" THEN (IF e = "endT" THEN "outEndT" ELSE "outEndS") ELSE e

EmptyAfter(cn, bs, sl) ==
    /\ proc = "serving"
    /\ bs = 0
    /\ \A r \in Slots : sl[r] # "retiring"
    /\ \A c \in Conns : IF Count = "all" THEN cn[c] \notin Open ELSE cn[c] # "greeted"

StartF(P, st, o) ==
    LET free == {r \in Slots : st.slot[r] = "unused"}
        r == IF free = {} THEN 0 ELSE Min(free)
    IN IF r # 0 /\ o = "ok"
       THEN [slot |-> [st.slot EXCEPT ![r] = "starting"], rs |-> st.rs, bs |-> r, req |-> Mark(st.req, P, <<"creator", r>>)]
       ELSE IF r # 0 /\ o = "emuFail"
       THEN [slot |-> [st.slot EXCEPT ![r] = "retiring"], rs |-> st.rs, bs |-> st.bs, req |-> AnswerAll(st.req, P)]
       ELSE [slot |-> st.slot, rs |-> st.rs, bs |-> st.bs, req |-> AnswerAll(st.req, P)]

CloseConn(c, peer) ==
    LET cn == [conn EXCEPT ![c] = "closed"]
        e == EmptyAfter(cn, bySession, slot)
    IN /\ conn' = cn
       /\ hold' = [hold EXCEPT ![c] = "none"]
       /\ released' = released \ {c}
       /\ req' = [req EXCEPT ![c] = [i \in Reqs |-> IF req[c][i][1] \in QueuedTags THEN <<"noAnswer", 0>> ELSE req[c][i]]]
       /\ att' = [att EXCEPT ![c] = NoAtt]
       /\ pq' = [pq EXCEPT ![c] = "empty"]
       /\ wire' = [wire EXCEPT ![c] = "none"]
       /\ unsent' = [unsent EXCEPT ![c] = FALSE]
       /\ owed' = [owed EXCEPT ![c] = owed[c] /\ ~peer]
       /\ ctrl' = [r \in Slots |-> IF ctrl[r] = c THEN "none" ELSE ctrl[r]]
       /\ proc' = IF e THEN "exitEmpty" ELSE proc
       /\ listener' = IF e THEN "closed" ELSE listener

StopT == IF bySession # 0 /\ slot[bySession] \in {"starting", "live", "closing"} THEN {bySession} ELSE {}
StopHit(c) == att[c][1] \in StopT /\ pq[c] \notin EndQ
StopLeaves(c) == StopHit(c) /\ att[c][2] = "live"
Owing(c) == att[c][1] # 0 /\ pq[c] \notin EndQ

DoStop(rq, relBase) ==
    LET waiting == {p \in Conns \X Reqs : rq[p[1]][p[2]] \in ({"creator", "successor"} \X StopT)}
        freed == {c \in Conns : StopLeaves(c) /\ hold[c] = "input"}
    IN /\ proc' = "stopping"
       /\ listener' = "closed"
       /\ firstBound' = "off"
       /\ slot' = [r \in Slots |-> IF r \in StopT THEN (IF slot[r] = "starting" THEN "unheld" ELSE "closing") ELSE slot[r]]
       /\ req' = AnswerAll(rq, waiting)
       /\ att' = [c \in Conns |-> IF StopLeaves(c) THEN NoAtt ELSE att[c]]
       /\ pq' = [c \in Conns |-> IF StopHit(c) /\ att[c][2] = "pending" THEN AddEnd(pq[c], "endS") ELSE pq[c]]
       /\ wire' = [c \in Conns |-> IF StopLeaves(c) THEN WireEnd(wire[c], "endS") ELSE wire[c]]
       /\ unsent' = [c \in Conns |-> unsent[c] \/ StopLeaves(c)]
       /\ owed' = [c \in Conns |-> owed[c] \/ Owing(c)]
       /\ hold' = [c \in Conns |-> IF c \in freed THEN "none" ELSE hold[c]]
       /\ ctrl' = [r \in Slots |-> IF r \in StopT THEN "none" ELSE ctrl[r]]
       /\ released' = relBase \cup freed
       /\ UNCHANGED <<conn, rs, bySession, over>>

OnlyReq(c, nr, keep) ==
    /\ req' = nr
    /\ Rel(c, keep, {})
    /\ UNCHANGED <<proc, listener, firstBound, conn, hold, att, pq, wire, unsent, owed, slot, rs, bySession, ctrl, over>>

HCreate(c, i) ==
    IF StopBegan /\ StopRefusal = "refuse"
    THEN OnlyReq(c, Ans(c, i), MoreAfter(c, i))
    ELSE IF bySession = 0
    THEN \E o \in Outcomes :
           LET s == StartF({<<c, i>>}, [slot |-> slot, rs |-> rs, bs |-> bySession, req |-> req], o)
           IN /\ slot' = s.slot
              /\ rs' = s.rs
              /\ bySession' = s.bs
              /\ req' = s.req
              /\ Rel(c, MoreAfter(c, i), {})
              /\ UNCHANGED <<proc, listener, firstBound, conn, hold, att, pq, wire, unsent, owed, ctrl, over>>
    ELSE IF slot[bySession] = "closing"
    THEN OnlyReq(c, [req EXCEPT ![c][i] = <<"successor", bySession>>], MoreAfter(c, i))
    ELSE IF slot[bySession] = "starting"
    THEN OnlyReq(c, [req EXCEPT ![c][i] = <<"creator", bySession>>], MoreAfter(c, i))
    ELSE OnlyReq(c, Ans(c, i), MoreAfter(c, i))

HStop(c, i) ==
    IF proc = "serving"
    THEN DoStop(Ans(c, i), IF MoreAfter(c, i) THEN released ELSE released \ {c})
    ELSE OnlyReq(c, Ans(c, i), MoreAfter(c, i))

HInput(c, i) ==
    LET r == att[c][1]
        nr == [req EXCEPT ![c][i] = <<"noAnswer", 0>>]
    IN IF r # 0 /\ ctrl[r] = c /\ slot[r] \in {"live", "closing"}
       THEN \E o \in (IF over[r] THEN {TRUE} ELSE BOOLEAN) :
              IF o
              THEN /\ req' = nr
                   /\ over' = [over EXCEPT ![r] = TRUE]
                   /\ hold' = [hold EXCEPT ![c] = "input"]
                   /\ Rel(c, FALSE, {})
                   /\ UNCHANGED <<proc, listener, firstBound, conn, att, pq, wire, unsent, owed, slot, rs, bySession, ctrl>>
              ELSE OnlyReq(c, nr, MoreAfter(c, i))
       ELSE OnlyReq(c, nr, MoreAfter(c, i))

HClose(c, i, r) ==
    IF slot[r] \in {"live", "closing", "ghost"}
    THEN /\ req' = [req EXCEPT ![c][i] = <<"closer", r>>]
         /\ slot' = [slot EXCEPT ![r] = IF slot[r] = "live" THEN "closing" ELSE slot[r]]
         /\ Rel(c, MoreAfter(c, i), {})
         /\ UNCHANGED <<proc, listener, firstBound, conn, hold, att, pq, wire, unsent, owed, rs, bySession, ctrl, over>>
    ELSE OnlyReq(c, Ans(c, i), MoreAfter(c, i))

HAttach(c, i, r) ==
    IF StopBegan /\ StopRefusal = "refuse"
    THEN OnlyReq(c, Ans(c, i), MoreAfter(c, i))
    ELSE IF att[c] # NoAtt
    THEN /\ CloseConn(c, FALSE)
         /\ UNCHANGED <<firstBound, slot, rs, bySession, over>>
    ELSE IF slot[r] \in {"live", "ghost"}
    THEN \E take \in BOOLEAN :
           /\ att' = [att EXCEPT ![c] = <<r, "pending">>]
           /\ pq' = [pq EXCEPT ![c] = "empty"]
           /\ wire' = [wire EXCEPT ![c] = "none"]
           /\ owed' = [owed EXCEPT ![c] = owed[c] \/ StopBegan]
           /\ ctrl' = [ctrl EXCEPT ![r] = IF take \/ ctrl[r] = "none" THEN c ELSE ctrl[r]]
           /\ req' = [req EXCEPT ![c][i] = <<"attaching", 0>>]
           /\ Rel(c, MoreAfter(c, i), {})
           /\ UNCHANGED <<proc, listener, firstBound, conn, hold, unsent, slot, rs, bySession, over>>
    ELSE OnlyReq(c, Ans(c, i), MoreAfter(c, i))

Handle(c, i) ==
    LET k == req[c][i] IN
    CASE k[1] = "qCreate" -> HCreate(c, i)
      [] k[1] = "qStop" -> HStop(c, i)
      [] k[1] = "qInput" -> HInput(c, i)
      [] k[1] = "qClose" -> HClose(c, i, k[2])
      [] k[1] = "qAttach" -> HAttach(c, i, k[2])

Accept(c) ==
    /\ Entry
    /\ listener = "open"
    /\ conn[c] = "unborn"
    /\ conn' = [conn EXCEPT ![c] = "pending"]
    /\ firstBound' = "off"
    /\ UNCHANGED <<proc, listener, hold, released, req, att, pq, wire, unsent, owed, slot, rs, bySession, ctrl, over>>

Hello(c) ==
    /\ Entry
    /\ conn[c] = "pending"
    /\ conn' = [conn EXCEPT ![c] = "checking"]
    /\ hold' = [hold EXCEPT ![c] = "hello"]
    /\ UNCHANGED <<proc, listener, firstBound, released, req, att, pq, wire, unsent, owed, slot, rs, bySession, ctrl, over>>

CapOK(c) ==
    /\ Entry
    /\ conn[c] = "checking"
    /\ conn' = [conn EXCEPT ![c] = "greeted"]
    /\ hold' = [hold EXCEPT ![c] = "none"]
    /\ released' = released \cup {c}
    /\ UNCHANGED <<proc, listener, firstBound, req, att, pq, wire, unsent, owed, slot, rs, bySession, ctrl, over>>

HelloFail(c) ==
    /\ Entry
    /\ conn[c] \in {"pending", "checking"}
    /\ CloseConn(c, FALSE)
    /\ UNCHANGED <<firstBound, slot, rs, bySession, over>>

Send(c) ==
    /\ Entry
    /\ proc \in {"serving", "stopping"}
    /\ conn[c] \in Open
    /\ \E i \in Reqs :
         /\ req[c][i] = <<"unsent", 0>>
         /\ \A j \in Reqs : j < i => req[c][j] # <<"unsent", 0>>
         /\ \E k \in SendKinds(c, i) : req' = [req EXCEPT ![c][i] = k]
    /\ released' = released \cup {c}
    /\ UNCHANGED <<proc, listener, firstBound, conn, hold, att, pq, wire, unsent, owed, slot, rs, bySession, ctrl, over>>

PumpStep(c) ==
    /\ c \in released
    /\ proc # "exited"
    /\ IF conn[c] = "greeted" /\ hold[c] = "none" /\ HasQ(c)
       THEN Handle(c, FirstQ(c))
       ELSE /\ released' = released \ {c}
            /\ UNCHANGED <<proc, listener, firstBound, conn, hold, req, att, pq, wire, unsent, owed, slot, rs, bySession, ctrl, over>>

Disconnect(c) ==
    /\ Entry
    /\ conn[c] \in Open
    /\ CloseConn(c, TRUE)
    /\ UNCHANGED <<firstBound, slot, rs, bySession, over>>

Flush(c) ==
    /\ Entry
    /\ conn[c] \in Open
    /\ unsent[c]
    /\ unsent' = [unsent EXCEPT ![c] = FALSE]
    /\ owed' = [owed EXCEPT ![c] = owed[c] /\ wire[c] # "endS"]
    /\ UNCHANGED <<proc, listener, firstBound, conn, hold, released, req, att, pq, wire, slot, rs, bySession, ctrl, over>>

Snapshot(c) ==
    /\ Entry
    /\ att[c][2] = "pending"
    /\ LET r == att[c][1]
           q == pq[c]
           w1 == WireSnap(wire[c])
           w2 == IF q \in {"out", "outEndT", "outEndS"} THEN WireOut(w1) ELSE w1
           w3 == IF q \in {"endT", "outEndT"} THEN WireEnd(w2, "endT")
                 ELSE IF q \in {"endS", "outEndS"} THEN WireEnd(w2, "endS")
                 ELSE w2
           ends == q \in EndQ
           fr == IF ends /\ hold[c] = "input" THEN {c} ELSE {}
       IN /\ wire' = [wire EXCEPT ![c] = w3]
          /\ unsent' = [unsent EXCEPT ![c] = TRUE]
          /\ pq' = [pq EXCEPT ![c] = "empty"]
          /\ att' = [att EXCEPT ![c] = IF ends THEN NoAtt ELSE <<r, "live">>]
          /\ hold' = [d \in Conns |-> IF d \in fr THEN "none" ELSE hold[d]]
          /\ released' = released \cup fr
          /\ req' = [req EXCEPT ![c] = [i \in Reqs |-> IF req[c][i][1] = "attaching" THEN AnswerReq(req[c][i]) ELSE req[c][i]]]
          /\ UNCHANGED <<proc, listener, firstBound, conn, owed, slot, rs, bySession, ctrl, over>>

Started(r) ==
    /\ Entry
    /\ rs[r] = "pending"
    /\ slot[r] \in {"starting", "closing", "unheld", "retiring", "gone"}
    /\ \E ok \in BOOLEAN :
         /\ rs' = [rs EXCEPT ![r] = IF slot[r] = "gone" THEN "ended" ELSE "started"]
         /\ slot' = [slot EXCEPT ![r] = IF ~ok THEN slot[r]
                                        ELSE IF slot[r] = "starting" THEN "live"
                                        ELSE IF slot[r] = "gone" THEN "ghost"
                                        ELSE slot[r]]
         /\ req' = IF ok /\ slot[r] = "starting" THEN AnswerAll(req, WithTag(req, "creator", r)) ELSE req
         /\ UNCHANGED <<proc, listener, firstBound, conn, hold, released, att, pq, wire, unsent, owed, bySession, ctrl, over>>

Finish(r) ==
    LET A == {c \in Conns : att[c][1] = r /\ pq[c] \notin EndQ}
        Lv == {c \in A : att[c][2] = "live"}
        Pd == A \ Lv
        Fr == {c \in Conns : hold[c] = "input" /\ att[c][1] = r}
        W == WithTag(req, "successor", r)
        base == [slot |-> [slot EXCEPT ![r] = "gone"],
                 rs |-> [rs EXCEPT ![r] = IF rs[r] = "started" THEN "ended" ELSE "pending"],
                 bs |-> 0,
                 req |-> AnswerAll(req, WithTag(req, "creator", r) \cup WithTag(req, "closer", r))]
        InlineC == {c \in Fr : HasQ(c) /\ req[c][FirstQ(c)][1] = "qCreate"}
        Picks == IF Pump = "inline" /\ InlineC # {} THEN InlineC ELSE {"none"}
    IN \E ic \in Picks, o1 \in Outcomes, o2 \in Outcomes :
         LET s1 == IF ic = "none" THEN base ELSE StartF({<<ic, FirstQ(ic)>>}, base, o1)
             s2 == IF W = {} THEN s1
                   ELSE IF Successor = "afterTeardown" THEN StartF(W, s1, o2)
                   ELSE [StartF(W, s1, o2) EXCEPT !.bs = 0]
             e == EmptyAfter(conn, s2.bs, s2.slot)
         IN /\ slot' = s2.slot
            /\ rs' = s2.rs
            /\ bySession' = s2.bs
            /\ req' = s2.req
            /\ att' = [c \in Conns |-> IF c \in Lv THEN NoAtt ELSE att[c]]
            /\ pq' = [c \in Conns |-> IF c \in Pd THEN AddEnd(pq[c], "endT") ELSE pq[c]]
            /\ wire' = [c \in Conns |-> IF c \in Lv THEN WireEnd(wire[c], "endT") ELSE wire[c]]
            /\ unsent' = [c \in Conns |-> unsent[c] \/ c \in Lv]
            /\ hold' = [c \in Conns |-> IF c \in Fr THEN "none" ELSE hold[c]]
            /\ released' = released \cup Fr
            /\ ctrl' = [ctrl EXCEPT ![r] = "none"]
            /\ over' = [over EXCEPT ![r] = FALSE]
            /\ proc' = IF e THEN "exitEmpty" ELSE proc
            /\ listener' = IF e THEN "closed" ELSE listener
            /\ UNCHANGED <<firstBound, conn, owed>>

RelayEnd(r) ==
    /\ Entry
    /\ slot[r] \in Alive
    /\ StartOrder = "startedFirst" => rs[r] = "started"
    /\ IF slot[r] = "retiring"
       THEN LET sl == [slot EXCEPT ![r] = "gone"]
                e == EmptyAfter(conn, bySession, sl)
            IN /\ slot' = sl
               /\ rs' = [rs EXCEPT ![r] = IF rs[r] = "started" THEN "ended" ELSE rs[r]]
               /\ proc' = IF e THEN "exitEmpty" ELSE proc
               /\ listener' = IF e THEN "closed" ELSE listener
               /\ UNCHANGED <<firstBound, conn, hold, released, req, att, pq, wire, unsent, owed, bySession, ctrl, over>>
       ELSE Finish(r)

HungEnd(r) ==
    /\ \/ slot[r] \in {"closing", "unheld", "retiring"}
       \/ slot[r] = "starting" /\ rs[r] = "started"
    /\ RelayEnd(r)

Output(r) ==
    /\ Entry
    /\ slot[r] \in {"live", "closing"}
    /\ LET A == {c \in Conns : att[c][1] = r /\ pq[c] \notin EndQ}
           L == {c \in A : att[c][2] = "live"}
       IN /\ A # {}
          /\ \E S \in SUBSET {c \in L : unsent[c]} :
               LET fr == {c \in S : hold[c] = "input"} IN
               /\ att' = [c \in Conns |-> IF c \in S THEN NoAtt ELSE att[c]]
               /\ pq' = [c \in Conns |-> IF c \in A \ L THEN "out" ELSE pq[c]]
               /\ wire' = [c \in Conns |-> IF c \in S THEN WireEnd(wire[c], "endSlow")
                                           ELSE IF c \in L THEN WireOut(wire[c])
                                           ELSE wire[c]]
               /\ unsent' = [c \in Conns |-> unsent[c] \/ c \in L]
               /\ hold' = [c \in Conns |-> IF c \in fr THEN "none" ELSE hold[c]]
               /\ released' = released \cup fr
               /\ ctrl' = [ctrl EXCEPT ![r] = IF ctrl[r] \in S THEN "none" ELSE ctrl[r]]
               /\ UNCHANGED <<proc, listener, firstBound, conn, req, owed, slot, rs, bySession, over>>

Drain(r) ==
    /\ Entry
    /\ over[r]
    /\ LET fr == {c \in Conns : hold[c] = "input" /\ att[c][1] = r} IN
       /\ over' = [over EXCEPT ![r] = FALSE]
       /\ hold' = [c \in Conns |-> IF c \in fr THEN "none" ELSE hold[c]]
       /\ released' = released \cup fr
       /\ UNCHANGED <<proc, listener, firstBound, conn, req, att, pq, wire, unsent, owed, slot, rs, bySession, ctrl>>

FirstBound ==
    /\ Entry
    /\ proc = "serving"
    /\ firstBound = "armed"
    /\ firstBound' = "off"
    /\ LET e == EmptyAfter(conn, bySession, slot) IN
       /\ proc' = IF e THEN "exitEmpty" ELSE proc
       /\ listener' = IF e THEN "closed" ELSE listener
    /\ UNCHANGED <<conn, hold, released, req, att, pq, wire, unsent, owed, slot, rs, bySession, ctrl, over>>

SigTerm ==
    /\ Entry
    /\ proc = "serving"
    /\ DoStop(req, released)

OnStopped ==
    /\ Entry
    /\ proc = "stopping"
    /\ \A r \in Slots : slot[r] \notin Alive
    /\ SnapshotWait => \A c \in Conns : att[c][2] # "pending"
    /\ proc' = "exitStop"
    /\ listener' = "closed"
    /\ UNCHANGED <<firstBound, conn, hold, released, req, att, pq, wire, unsent, owed, slot, rs, bySession, ctrl, over>>

ExitClose(c) ==
    /\ Entry
    /\ proc \in Exiting
    /\ conn[c] \in Open
    /\ ExitFlush = "flush" => ~unsent[c]
    /\ CloseConn(c, FALSE)
    /\ UNCHANGED <<firstBound, slot, rs, bySession, over>>

BoundDestroy(c) ==
    /\ ExitFlush = "flush"
    /\ Entry
    /\ proc \in Exiting
    /\ conn[c] \in Open
    /\ unsent[c]
    /\ CloseConn(c, TRUE)
    /\ UNCHANGED <<firstBound, slot, rs, bySession, over>>

Exited ==
    /\ Entry
    /\ proc \in Exiting
    /\ \A c \in Conns : conn[c] \notin Open
    /\ proc' = "exited"
    /\ UNCHANGED <<listener, firstBound, conn, hold, released, req, att, pq, wire, unsent, owed, slot, rs, bySession, ctrl, over>>

Done == proc = "exited"

Terminated == Done /\ UNCHANGED vars

Next ==
    \/ \E c \in Conns :
         \/ Accept(c) \/ Hello(c) \/ CapOK(c) \/ HelloFail(c) \/ Send(c) \/ PumpStep(c)
         \/ Disconnect(c) \/ Flush(c) \/ Snapshot(c) \/ ExitClose(c) \/ BoundDestroy(c)
    \/ \E r \in Slots : Started(r) \/ RelayEnd(r) \/ Output(r) \/ Drain(r)
    \/ FirstBound \/ SigTerm \/ OnStopped \/ Exited
    \/ Terminated

Fairness ==
    /\ \A c \in Conns :
         /\ WF_vars(PumpStep(c))
         /\ WF_vars(CapOK(c))
         /\ WF_vars(HelloFail(c))
         /\ WF_vars(Snapshot(c))
         /\ WF_vars(ExitClose(c))
         /\ WF_vars(BoundDestroy(c))
    /\ \A r \in Slots : WF_vars(Started(r)) /\ WF_vars(HungEnd(r))
    /\ WF_vars(FirstBound)
    /\ WF_vars(OnStopped)
    /\ WF_vars(Exited)

Spec == Init /\ [][Next]_vars /\ Fairness

Symmetry == Permutations(Conns)

OneTerminalPerSession == Cardinality({r \in Slots : slot[r] \in Alive}) <= 1

AnswerOnce == \A c \in Conns, i \in Reqs : req[c][i][1] # "dup"

AttachedFirst == \A c \in Conns : wire[c] # "badFirst"

EndedOnce == \A c \in Conns : wire[c] # "badAfterEnd"

StopReachesEveryViewer == \A c \in Conns : conn[c] = "closed" => ~owed[c]

NoAcceptedConnectionCut == proc = "exitEmpty" => \A c \in Conns : conn[c] \notin Open

ListenerClosedOnExit == proc \in {"exitEmpty", "exitStop", "exited"} => listener = "closed"

Waiting(c, i) == req[c][i][1] \in QueuedTags \cup WaitTags

EveryRequestAnswered ==
    \A c \in Conns, i \in Reqs :
        (Waiting(c, i) /\ conn[c] \in Open) ~> (~Waiting(c, i) \/ conn[c] = "closed" \/ hold[c] = "input")

StopEnds == (proc = "stopping") ~> (proc = "exited")

EmptyServing ==
    /\ proc = "serving"
    /\ bySession = 0
    /\ \A r \in Slots : slot[r] # "retiring"
    /\ \A c \in Conns : conn[c] \notin Open

EmptyHostExits == EmptyServing ~> (proc = "exited" \/ \E c \in Conns : conn[c] \in Open)

=============================================================================

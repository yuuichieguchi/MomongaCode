--------------------------- MODULE PowerShellReading ---------------------------
EXTENDS Naturals, Sequences, TLC

CONSTANTS N, L

PathClasses == {"absolute", "homeBackslash", "homeSlash", "relative", "variable",
                "wildcard", "device", "provider", "driveRelative", "unknownParameter",
                "unc", "rootRelative", "literalWithWildcardChars"}
RedirectClasses == (PathClasses \ {"literalWithWildcardChars"}) \cup {"null"}
TargetClasses == PathClasses \cup RedirectClasses
DocumentedClasses == {"absolute", "homeBackslash", "homeSlash", "unc"}
RelativeClasses == {"relative", "literalWithWildcardChars"}
PathForms == {"pathCmdlet", "redirect", "redirectNoCmd"}
Moving == {"location", "dotSource"}
InvisibleMoving == {"dynamicName", "script"}
PlainKinds == {"ordinary"} \cup Moving \cup InvisibleMoving
Hosts == {"iex", "powershell", "pwsh", "cmd", "startProcess"}
ReadingHosts == {"iex", "powershell", "pwsh"}
ChildHosts == {"powershell", "pwsh"}
UnreadablePayloads == {"dynamic", "encoded", "unknownCliOption", "otherEdition", "piped", "block"}
Payloads == UnreadablePayloads \cup {"readable", "none"}
Origins == {"own", "nested"}
SegKinds == {"ordinary", "location", "dotSource", "dynamicName", "script", "pathCmdlet",
             "redirect", "wordless", "payloadHost", "startProcess"}
Kinds == PlainKinds \cup PathForms \cup {"payload", "loop", "none"}

InnerStmts ==
    {[kind |-> k, cls |-> "none"] : k \in PlainKinds}
    \cup {[kind |-> "pathCmdlet", cls |-> c] : c \in PathClasses}
    \cup {[kind |-> k, cls |-> c] : k \in {"redirect", "redirectNoCmd"}, c \in RedirectClasses}

InnerSeqs == UNION {[1..k -> InnerStmts] : k \in 0..L}

NoInner == <<>>

Stmt(k, c, h, p, i, a, g, d) ==
    [kind |-> k, cls |-> c, host |-> h, payload |-> p, inner |-> i, alsoMoves |-> a,
     argMoves |-> g, deferred |-> d]

RedirectMoves == {<<FALSE, FALSE>>, <<TRUE, FALSE>>, <<FALSE, TRUE>>}

PlainStmts == {Stmt(k, "none", "none", "none", NoInner, FALSE, FALSE, FALSE) : k \in PlainKinds}

PathStmts ==
    {Stmt("pathCmdlet", c, "none", "none", NoInner, a, FALSE, d) :
        c \in PathClasses, a \in BOOLEAN, d \in BOOLEAN}
    \cup {Stmt(k, c, "none", "none", NoInner, mv[1], mv[2], d) :
        k \in {"redirect", "redirectNoCmd"}, c \in RedirectClasses, mv \in RedirectMoves, d \in BOOLEAN}

PayloadStmts ==
    {Stmt("payload", "none", h, "readable", i, a, FALSE, d) :
        h \in Hosts, i \in InnerSeqs, a \in BOOLEAN, d \in BOOLEAN}
    \cup {Stmt("payload", "none", h, p, NoInner, a, FALSE, d) :
        h \in Hosts, p \in UnreadablePayloads, a \in BOOLEAN, d \in BOOLEAN}

LoopStmts == {Stmt("loop", "none", "none", "none", i, FALSE, FALSE, FALSE) : i \in InnerSeqs}

Statements == PlainStmts \cup PathStmts \cup PayloadStmts \cup LoopStmts

NoStmt == Stmt("none", "none", "none", "none", NoInner, FALSE, FALSE, FALSE)

Segs == [origin : Origins, kind : SegKinds]
Targets == [origin : Origins, cls : TargetClasses, idx : 0..L]
Spots == [at : 1..N, idx : 0..L]

NoOut == [segs |-> {}, nested |-> {}, unanalysable |-> {}, targets |-> {}]

VARIABLES pos, stmt, out, moved, held, emitted, finished, before, seen, deferredRelAt

vars == <<pos, stmt, out, moved, held, emitted, finished, before, seen, deferredRelAt>>

Resolvable(c, blocked) == c \in DocumentedClasses \/ (c \in RelativeClasses /\ ~blocked)

SegKindOf(k) == IF k = "redirectNoCmd" THEN "wordless" ELSE k

HostSeg == [origin |-> "own", kind |-> "payloadHost"]

Reads(s) == s.kind = "payload" /\ s.host \in ReadingHosts /\ s.payload = "readable"

InnerIdx(s) == DOMAIN s.inner

StatementMoves(s) ==
    \/ s.kind \in Moving \cup InvisibleMoving
    \/ s.alsoMoves
    \/ s.argMoves
    \/ /\ s.kind = "payload"
       /\ s.host = "iex"
       /\ \/ s.payload # "readable"
          \/ \E i \in InnerIdx(s) : s.inner[i].kind \in Moving \cup InvisibleMoving
    \/ s.kind = "loop" /\ \E i \in InnerIdx(s) : s.inner[i].kind \in Moving \cup InvisibleMoving

EarlierInnerMove(s, i) ==
    s.host # "iex" /\ \E j \in InnerIdx(s) : j < i /\ s.inner[j].kind \in Moving \cup InvisibleMoving

DynamicMarks(s) ==
    IF \/ s.kind = "dynamicName"
       \/ (Reads(s) \/ s.kind = "loop") /\ \E i \in InnerIdx(s) : s.inner[i].kind = "dynamicName"
    THEN {"dynamicName"} ELSE {}

ArgumentForms == {"pathCmdlet"}
RedirectForms == {"redirect", "redirectNoCmd"}

OwnBlocked(s, m) == m \/ s.deferred \/ (s.kind \in ArgumentForms /\ s.alsoMoves) \/ s.argMoves

NestedBlocked(s, m, i) == m \/ StatementMoves(s) \/ s.deferred \/ EarlierInnerMove(s, i)

NestedTargets(s, m) ==
    {[origin |-> "nested", cls |-> s.inner[i].cls, idx |-> i] :
        i \in {j \in InnerIdx(s) : s.inner[j].kind \in PathForms
                                   /\ Resolvable(s.inner[j].cls, NestedBlocked(s, m, j))}}

BodyBlocked(s, m, i) ==
    m \/ IF s.inner[i].kind \in RedirectForms THEN EarlierInnerMove(s, i) ELSE StatementMoves(s)

BodyTargets(s, m) ==
    {[origin |-> "nested", cls |-> s.inner[i].cls, idx |-> i] :
        i \in {j \in InnerIdx(s) : s.inner[j].kind \in PathForms
                                   /\ Resolvable(s.inner[j].cls, BodyBlocked(s, m, j))}}

Read(s, m) ==
    CASE s.kind = "loop" ->
           [segs |-> {[origin |-> "nested", kind |-> SegKindOf(s.inner[i].kind)] : i \in InnerIdx(s)},
            nested |-> {}, unanalysable |-> DynamicMarks(s),
            targets |-> BodyTargets(s, m)]
      [] s.kind \in PlainKinds \cup PathForms ->
           [segs |-> {[origin |-> "own", kind |-> SegKindOf(s.kind)]}, nested |-> {},
            unanalysable |-> DynamicMarks(s),
            targets |-> IF s.kind \in PathForms /\ Resolvable(s.cls, OwnBlocked(s, m))
                        THEN {[origin |-> "own", cls |-> s.cls, idx |-> 0]} ELSE {}]
      [] s.host = "startProcess" ->
           [segs |-> {[origin |-> "own", kind |-> "startProcess"]}, nested |-> {},
            unanalysable |-> {}, targets |-> {}]
      [] Reads(s) ->
           [segs |-> {HostSeg} \cup {[origin |-> "nested", kind |-> SegKindOf(s.inner[i].kind)] :
                                      i \in InnerIdx(s)},
            nested |-> {}, unanalysable |-> DynamicMarks(s),
            targets |-> NestedTargets(s, m)]
      [] OTHER ->
           [segs |-> {HostSeg}, nested |-> {}, unanalysable |-> {s.host}, targets |-> {}]

HeldBy(s, p) ==
    IF ~s.deferred THEN {}
    ELSE IF s.kind \in PathForms
         THEN IF s.cls \in RelativeClasses THEN {[at |-> p, idx |-> 0]} ELSE {}
    ELSE IF Reads(s)
         THEN {[at |-> p, idx |-> i] :
                 i \in {j \in InnerIdx(s) : /\ s.inner[j].kind \in PathForms
                                            /\ s.inner[j].cls \in RelativeClasses
                                            /\ ~EarlierInnerMove(s, j)}}
    ELSE {}

ChangesLocation(s) ==
    \/ s.kind \in {"location", "dotSource", "dynamicName", "script"}
    \/ s.kind \in {"pathCmdlet", "redirect", "redirectNoCmd", "payload"} /\ s.alsoMoves
    \/ s.kind \in {"redirect", "redirectNoCmd"} /\ s.argMoves
    \/ s.kind = "payload" /\ s.host = "iex" /\ s.payload \in UnreadablePayloads
    \/ /\ s.kind = "payload"
       /\ s.host = "iex"
       /\ s.payload = "readable"
       /\ \E i \in DOMAIN s.inner :
            s.inner[i].kind \in {"location", "dotSource", "dynamicName", "script"}
    \/ /\ s.kind = "loop"
       /\ \E i \in DOMAIN s.inner :
            s.inner[i].kind \in {"location", "dotSource", "dynamicName", "script"}

InnerMovedBefore(s, i) ==
    /\ s.host \in ChildHosts
    /\ \E j \in 1..(i - 1) : s.inner[j].kind \in {"location", "dotSource", "dynamicName", "script"}

DeferredRelativeSpots(s, p) ==
    IF s.deferred /\ s.kind \in {"pathCmdlet", "redirect", "redirectNoCmd"} /\ s.cls \in {"relative", "literalWithWildcardChars"}
    THEN {[at |-> p, idx |-> 0]}
    ELSE {[at |-> p, idx |-> i] :
            i \in {j \in DOMAIN s.inner :
                     /\ s.deferred
                     /\ s.kind = "payload"
                     /\ s.payload = "readable"
                     /\ s.host \in {"iex", "powershell", "pwsh"}
                     /\ s.inner[j].kind \in {"pathCmdlet", "redirect", "redirectNoCmd"}
                     /\ s.inner[j].cls \in {"relative", "literalWithWildcardChars"}
                     /\ ~InnerMovedBefore(s, j)}}

Init ==
    /\ pos = 0
    /\ stmt = NoStmt
    /\ out = NoOut
    /\ moved = FALSE
    /\ held = {}
    /\ emitted = {}
    /\ finished = FALSE
    /\ before = FALSE
    /\ seen = FALSE
    /\ deferredRelAt = {}

ReadStatement(s) ==
    /\ pos < N
    /\ pos' = pos + 1
    /\ stmt' = s
    /\ out' = Read(s, moved)
    /\ moved' = (moved \/ StatementMoves(s))
    /\ held' = (held \cup HeldBy(s, pos + 1))
    /\ before' = seen
    /\ seen' = (seen \/ ChangesLocation(s))
    /\ deferredRelAt' = (deferredRelAt \cup DeferredRelativeSpots(s, pos + 1))
    /\ UNCHANGED <<emitted, finished>>

Finish ==
    /\ pos = N
    /\ ~finished
    /\ emitted' = (IF moved THEN {} ELSE held)
    /\ finished' = TRUE
    /\ UNCHANGED <<pos, stmt, out, moved, held, before, seen, deferredRelAt>>

Done == finished

Terminated == Done /\ UNCHANGED vars

Next == (\E s \in Statements : ReadStatement(s)) \/ Finish \/ Terminated

Spec == Init /\ [][Next]_vars

TypeOK ==
    /\ pos \in 0..N
    /\ stmt.kind \in Kinds
    /\ stmt.cls \in TargetClasses \cup {"none"}
    /\ stmt.host \in Hosts \cup {"none"}
    /\ stmt.payload \in Payloads
    /\ stmt.inner \in InnerSeqs
    /\ stmt.alsoMoves \in BOOLEAN
    /\ stmt.argMoves \in BOOLEAN
    /\ stmt.deferred \in BOOLEAN
    /\ out \in [segs : SUBSET Segs, nested : SUBSET InnerStmts,
                unanalysable : SUBSET (Hosts \cup {"dynamicName"}), targets : SUBSET Targets]
    /\ moved \in BOOLEAN
    /\ held \subseteq Spots
    /\ emitted \subseteq Spots
    /\ finished \in BOOLEAN
    /\ before \in BOOLEAN
    /\ seen \in BOOLEAN
    /\ deferredRelAt \subseteq Spots

Fresh == pos > 0

Unresolvable == {"variable", "wildcard", "device", "provider",
                 "driveRelative", "unknownParameter", "null", "rootRelative"}

ReadNest(s) ==
    s.kind = "payload" /\ s.host \in {"iex", "powershell", "pwsh"} /\ s.payload = "readable"

IsLoop(s) == s.kind = "loop"

Passes == {1, 2}

PassMovedBefore(s, b, i, p) ==
    \/ b
    \/ \E j \in DOMAIN s.inner :
         /\ s.inner[j].kind \in {"location", "dotSource", "dynamicName", "script"}
         /\ (p >= 2 \/ j < i)

PassTargets(s, b, p) ==
    {[origin |-> "nested", cls |-> s.inner[i].cls, idx |-> i] :
        i \in {j \in DOMAIN s.inner :
                 /\ IsLoop(s)
                 /\ s.inner[j].kind \in {"pathCmdlet", "redirect", "redirectNoCmd"}
                 /\ \/ s.inner[j].cls \in {"absolute", "homeBackslash", "homeSlash", "unc"}
                    \/ s.inner[j].cls \in {"relative", "literalWithWildcardChars"}
                       /\ ~PassMovedBefore(s, b, j, p)}}

LoopArgumentStatementRule(s, i) == s.inner[i].kind = "pathCmdlet" /\ ChangesLocation(s)

LoopExpected(s, b) ==
    {t \in UNION {PassTargets(s, b, p) : p \in Passes} :
        ~(t.cls \in {"relative", "literalWithWildcardChars"} /\ LoopArgumentStatementRule(s, t.idx))}

Unreadable(s) ==
    /\ s.kind = "payload"
    /\ \/ s.host = "cmd"
       \/ s.host \in {"iex", "powershell", "pwsh"} /\ s.payload \in UnreadablePayloads

HasDynamicName(s) ==
    \/ s.kind = "dynamicName"
    \/ (ReadNest(s) \/ IsLoop(s)) /\ \E i \in DOMAIN s.inner : s.inner[i].kind = "dynamicName"

InnerKind(i) == IF i.kind = "redirectNoCmd" THEN "wordless" ELSE i.kind

OwnKind(s) ==
    CASE s.kind = "redirectNoCmd" -> "wordless"
      [] s.kind = "payload" /\ s.host = "startProcess" -> "startProcess"
      [] s.kind = "payload" -> "payloadHost"
      [] OTHER -> s.kind

ArgumentRelativeAllowed(s, b) == ~b /\ ~ChangesLocation(s) /\ ~s.deferred

RedirectRelativeAllowed(s, b) == ~b /\ ~s.deferred /\ ~s.argMoves

OwnRelativeAllowed(s, b) ==
    IF s.kind \in RedirectForms THEN RedirectRelativeAllowed(s, b) ELSE ArgumentRelativeAllowed(s, b)

NestedRelativeAllowed(s, b, i) == ArgumentRelativeAllowed(s, b) /\ ~InnerMovedBefore(s, i)

ExpectedTargets(s, b) ==
    (IF /\ s.kind \in {"pathCmdlet", "redirect", "redirectNoCmd"}
        /\ \/ s.cls \in {"absolute", "homeBackslash", "homeSlash", "unc"}
           \/ s.cls \in {"relative", "literalWithWildcardChars"} /\ OwnRelativeAllowed(s, b)
     THEN {[origin |-> "own", cls |-> s.cls, idx |-> 0]} ELSE {})
    \cup
    {[origin |-> "nested", cls |-> s.inner[i].cls, idx |-> i] :
        i \in {j \in DOMAIN s.inner :
                 /\ ReadNest(s)
                 /\ s.inner[j].kind \in {"pathCmdlet", "redirect", "redirectNoCmd"}
                 /\ \/ s.inner[j].cls \in {"absolute", "homeBackslash", "homeSlash", "unc"}
                    \/ s.inner[j].cls \in {"relative", "literalWithWildcardChars"}
                       /\ NestedRelativeAllowed(s, b, j)}}
    \cup
    LoopExpected(s, b)

UnresolvableNeverEmitted ==
    \A t \in out.targets : t.cls \notin Unresolvable

IsRedirectTarget(t) == t.origin = "own" /\ stmt.kind \in RedirectForms

RelativeOnlyBeforeLocationChange ==
    \A t \in out.targets :
        t.cls \in RelativeClasses =>
            CASE IsRedirectTarget(t) -> ~before /\ ~stmt.deferred /\ ~stmt.argMoves
              [] IsLoop(stmt) -> ~PassMovedBefore(stmt, before, t.idx, 1)
                                 /\ ~LoopArgumentStatementRule(stmt, t.idx)
              [] OTHER -> ~before /\ ~ChangesLocation(stmt) /\ ~stmt.deferred

RedirectOfStatementBoundBeforeItRuns ==
    Fresh /\ stmt.kind \in RedirectForms /\ stmt.cls \in RelativeClasses
          /\ ~before /\ ~stmt.deferred /\ ~stmt.argMoves =>
        [origin |-> "own", cls |-> stmt.cls, idx |-> 0] \in out.targets

ArgumentEvaluationMoveBlocksRedirect ==
    /\ \A t \in out.targets : t.cls \in RelativeClasses /\ IsRedirectTarget(t) => ~stmt.argMoves
    /\ Fresh /\ stmt.argMoves => moved /\ seen

LoopRelativeFromFirstPass ==
    Fresh /\ IsLoop(stmt) =>
        \A t \in out.targets :
            t.cls \in RelativeClasses => t \in PassTargets(stmt, before, 1)

LoopEmitsResolvableOfEveryPass ==
    Fresh /\ IsLoop(stmt) => out.targets = LoopExpected(stmt, before)

LoopMoveCountsForLater ==
    Fresh /\ IsLoop(stmt) /\ ChangesLocation(stmt) => moved /\ seen

ReadablePayloadFlattened ==
    /\ out.nested = {}
    /\ Fresh /\ ReadNest(stmt) =>
         \A i \in DOMAIN stmt.inner :
             [origin |-> "nested", kind |-> InnerKind(stmt.inner[i])] \in out.segs

UnreadablePayloadAsks ==
    Fresh /\ Unreadable(stmt) =>
        /\ stmt.host \in out.unanalysable
        /\ \A g \in out.segs : g.origin = "own"
        /\ out.targets = {}

OuterNameOnly ==
    /\ Fresh /\ stmt.kind = "payload" /\ stmt.host = "startProcess" =>
         /\ out.segs = {[origin |-> "own", kind |-> "startProcess"]}
         /\ out.unanalysable = {}
         /\ out.targets = {}
    /\ Fresh /\ stmt.kind \in {"dotSource", "script"} =>
         /\ out.segs = {[origin |-> "own", kind |-> stmt.kind]}
         /\ out.unanalysable = {}
         /\ out.targets = {}
    /\ Fresh /\ stmt.kind = "dynamicName" =>
         /\ out.segs = {[origin |-> "own", kind |-> "dynamicName"]}
         /\ out.unanalysable = {"dynamicName"}
         /\ out.targets = {}

EveryPathOfDocumentedFormsMatched ==
    Fresh => ExpectedTargets(stmt, before) \subseteq out.targets

RedirectWithoutCommandKept ==
    Fresh /\ stmt.kind = "redirectNoCmd" =>
        /\ [origin |-> "own", kind |-> "wordless"] \in out.segs
        /\ ExpectedTargets(stmt, before) \subseteq out.targets

EveryStatementSegmented ==
    /\ Fresh /\ ~IsLoop(stmt) => [origin |-> "own", kind |-> OwnKind(stmt)] \in out.segs
    /\ Fresh /\ IsLoop(stmt) =>
         \A i \in DOMAIN stmt.inner : [origin |-> "nested", kind |-> InnerKind(stmt.inner[i])] \in out.segs

NoGuess ==
    /\ Fresh =>
        /\ \A g \in out.segs :
             \/ g = [origin |-> "own", kind |-> OwnKind(stmt)] /\ ~IsLoop(stmt)
             \/ /\ g.origin = "nested" /\ (ReadNest(stmt) \/ IsLoop(stmt))
                /\ \E i \in DOMAIN stmt.inner : g.kind = InnerKind(stmt.inner[i])
        /\ \A t \in out.targets :
             \/ /\ t.origin = "own" /\ t.idx = 0
                /\ stmt.kind \in {"pathCmdlet", "redirect", "redirectNoCmd"} /\ t.cls = stmt.cls
             \/ /\ t.origin = "nested" /\ (ReadNest(stmt) \/ IsLoop(stmt)) /\ t.idx \in DOMAIN stmt.inner
                /\ stmt.inner[t.idx].kind \in {"pathCmdlet", "redirect", "redirectNoCmd"}
                /\ t.cls = stmt.inner[t.idx].cls
        /\ \A h \in out.unanalysable :
             \/ h = stmt.host /\ Unreadable(stmt)
             \/ h = "dynamicName" /\ HasDynamicName(stmt)
        /\ HasDynamicName(stmt) => "dynamicName" \in out.unanalysable
    /\ emitted \subseteq deferredRelAt

ReaderLocationFollowsSource == moved = seen

DeferredRelativeOnlyWithoutAnyMove ==
    /\ \A t \in out.targets : t.cls \in {"relative", "literalWithWildcardChars"} => ~stmt.deferred
    /\ finished /\ emitted # {} => ~seen

CompoundStatementRelativeOmitted ==
    /\ \A t \in out.targets :
         t.cls \in RelativeClasses =>
             \/ ~ChangesLocation(stmt)
             \/ IsRedirectTarget(t) /\ ~stmt.argMoves
             \/ /\ IsLoop(stmt) /\ stmt.inner[t.idx].kind \in RedirectForms
                /\ ~PassMovedBefore(stmt, before, t.idx, 1)
    /\ finished /\ emitted # {} => ~seen

EveryDocumentedTargetEmitted ==
    /\ Fresh => out.targets = ExpectedTargets(stmt, before)
    /\ finished => emitted = (IF seen THEN {} ELSE deferredRelAt)
=============================================================================

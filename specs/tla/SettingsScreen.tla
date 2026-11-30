---------------------------- MODULE SettingsScreen ----------------------------
EXTENDS Naturals, Sequences

CONSTANTS MaxQueued

Values == {"Plain", "Confirm", "Unusable"}
Kinds == {"step", "enter", "esc", "ctrlc", "key", "move"}

VARIABLES file, target, open, busy, dialog, drawn, notice, search, queue, aside, inputBox, chat, perm, layered

vars == <<file, target, open, busy, dialog, drawn, notice, search, queue, aside, inputBox, chat, perm, layered>>

Targets(v) ==
    CASE v = "Plain" -> {"Confirm"}
      [] v = "Confirm" -> {"Plain"}
      [] v = "Unusable" -> {"Plain", "Confirm"}

BoundedSeq(S, n) == UNION {[1..k -> S] : k \in 0..n}

KeyIn(s) == \E i \in 1..Len(s) : s[i] = "key"

TypeOK ==
    /\ file \in Values
    /\ target \in {"none", "Plain", "Confirm"}
    /\ open \in BOOLEAN
    /\ busy \in {"idle", "check", "opening", "save", "read"}
    /\ dialog \in {"none", "question", "saveTo"}
    /\ drawn \in BOOLEAN
    /\ notice \in {"empty", "info", "fail"}
    /\ search \in BOOLEAN
    /\ queue \in BoundedSeq(Kinds, MaxQueued)
    /\ aside \in BOOLEAN
    /\ inputBox \in BOOLEAN
    /\ chat \in BOOLEAN
    /\ perm \in {"none", "waiting", "shown"}
    /\ layered \in BOOLEAN

Init ==
    /\ file \in Values
    /\ target = "none"
    /\ open = FALSE
    /\ busy = "idle"
    /\ dialog = "none"
    /\ drawn = FALSE
    /\ notice = "empty"
    /\ search = FALSE
    /\ queue = <<>>
    /\ aside = FALSE
    /\ inputBox = FALSE
    /\ chat = FALSE
    /\ perm = "none"
    /\ layered \in BOOLEAN

OpenScreen ==
    /\ ~open
    /\ busy = "idle"
    /\ perm # "shown"
    /\ open' = TRUE
    /\ busy' = "check"
    /\ UNCHANGED <<file, target, dialog, drawn, notice, search, queue, aside, inputBox, chat, perm, layered>>

ArriveClosed ==
    /\ ~open
    /\ perm # "shown"
    /\ inputBox' = TRUE
    /\ UNCHANGED <<file, target, open, busy, dialog, drawn, notice, search, queue, aside, chat, perm, layered>>

CheckEnd ==
    /\ busy = "check"
    /\ busy' = "idle"
    /\ UNCHANGED <<file, target, open, dialog, drawn, notice, search, queue, aside, inputBox, chat, perm, layered>>

SaveSucceeds ==
    /\ busy = "save"
    /\ busy' = "read"
    /\ target' = "none"
    /\ file' = target
    /\ notice' \in {"empty", "info"}
    /\ UNCHANGED <<open, dialog, drawn, search, queue, aside, inputBox, chat, perm, layered>>

SaveOverridden ==
    /\ busy = "save"
    /\ layered
    /\ busy' = "read"
    /\ target' = "none"
    /\ notice' = "info"
    /\ UNCHANGED <<file, open, dialog, drawn, search, queue, aside, inputBox, chat, perm, layered>>

SaveFails ==
    /\ busy = "save"
    /\ busy' = "read"
    /\ target' = "none"
    /\ notice' = "fail"
    /\ UNCHANGED <<file, open, dialog, drawn, search, queue, aside, inputBox, chat, perm, layered>>

SaveEnd == SaveSucceeds \/ SaveOverridden \/ SaveFails

ReadEnd ==
    /\ busy = "read"
    /\ busy' = "idle"
    /\ UNCHANGED <<file, target, open, dialog, drawn, notice, search, queue, aside, inputBox, chat, perm, layered>>

StartSave(t, rest) ==
    /\ busy' = "save"
    /\ dialog' = "none"
    /\ drawn' = FALSE
    /\ target' = t
    /\ queue' = rest
    /\ aside' = FALSE
    /\ UNCHANGED <<file, open, notice, search, inputBox, chat, perm, layered>>

OpenDialog(d, t, rest) ==
    /\ busy' = "idle"
    /\ dialog' = d
    /\ drawn' = FALSE
    /\ target' = t
    /\ queue' = rest
    /\ aside' = FALSE
    /\ UNCHANGED <<file, open, notice, search, inputBox, chat, perm, layered>>

EndAction(rest) ==
    /\ busy' = "read"
    /\ dialog' = "none"
    /\ drawn' = FALSE
    /\ target' = "none"
    /\ queue' = rest
    /\ aside' = FALSE
    /\ UNCHANGED <<file, open, notice, search, inputBox, chat, perm, layered>>

Begin(rest) ==
    /\ busy' = "opening"
    /\ queue' = rest
    /\ UNCHANGED <<file, target, open, dialog, drawn, notice, search, aside, inputBox, chat, perm, layered>>

Ignore(rest) ==
    /\ queue' = rest
    /\ UNCHANGED <<file, target, open, busy, dialog, drawn, notice, search, aside, inputBox, chat, perm, layered>>

ToInputBox(rest) ==
    /\ queue' = rest
    /\ inputBox' = TRUE
    /\ UNCHANGED <<file, target, open, busy, dialog, drawn, notice, search, aside, chat, perm, layered>>

CloseScreen(rest) ==
    /\ open' = FALSE
    /\ notice' = "empty"
    /\ search' = FALSE
    /\ queue' = <<>>
    /\ IF perm = "waiting"
          THEN /\ perm' = "shown"
               /\ inputBox' = (inputBox \/ KeyIn(rest))
          ELSE /\ perm' = perm
               /\ inputBox' = (inputBox \/ rest # <<>>)
    /\ UNCHANGED <<file, target, busy, dialog, drawn, aside, chat, layered>>

AfterConfirm(t, rest) ==
    IF layered THEN OpenDialog("saveTo", t, rest) ELSE StartSave(t, rest)

ResolveStep ==
    \E t \in Targets(file) :
        IF t = "Confirm"
           THEN OpenDialog("question", t, IF aside THEN <<>> ELSE queue)
           ELSE IF layered
                   THEN OpenDialog("saveTo", t, IF aside THEN <<>> ELSE queue)
                   ELSE StartSave(t, queue)

Resolve ==
    /\ open
    /\ busy = "opening"
    /\ \/ ResolveStep
       \/ EndAction(queue)

OnList(k, rest) ==
    CASE k \in {"step", "enter"} -> Begin(rest)
      [] k = "esc" -> IF search
                      THEN /\ search' = FALSE
                           /\ queue' = rest
                           /\ UNCHANGED <<file, target, open, busy, dialog, drawn, notice, aside, inputBox, chat, perm, layered>>
                      ELSE CloseScreen(rest)
      [] k = "ctrlc" -> CloseScreen(rest)
      [] k = "key" -> /\ search' = TRUE
                      /\ queue' = rest
                      /\ UNCHANGED <<file, target, open, busy, dialog, drawn, notice, aside, inputBox, chat, perm, layered>>
      [] k = "move" -> Ignore(rest)

OnQuestion(k, rest) ==
    CASE k = "enter" -> \/ EndAction(rest)
                        \/ AfterConfirm(target, rest)
      [] k \in {"esc", "ctrlc"} -> EndAction(rest)
      [] k \in {"step", "move"} -> Ignore(rest)
      [] k = "key" -> ToInputBox(rest)

OnSaveTo(k, rest) ==
    CASE k = "enter" -> StartSave(target, rest)
      [] k \in {"esc", "ctrlc"} -> EndAction(rest)
      [] k \in {"step", "move"} -> Ignore(rest)
      [] k = "key" -> ToInputBox(rest)

Dispatch(k, rest) ==
    CASE dialog = "none" -> OnList(k, rest)
      [] dialog = "question" -> OnQuestion(k, rest)
      [] dialog = "saveTo" -> OnSaveTo(k, rest)

TakesInput == busy = "idle" /\ (dialog = "none" \/ drawn)

UpNotDrawn == busy = "idle" /\ dialog # "none" /\ ~drawn

ActNow(k) ==
    /\ open
    /\ TakesInput
    /\ queue = <<>>
    /\ Dispatch(k, <<>>)

Keep(k) ==
    /\ open
    /\ Len(queue) < MaxQueued
    /\ ~aside
    /\ \/ busy \in {"check", "save", "read"}
       \/ (queue # <<>> /\ ~UpNotDrawn)
    /\ queue' = Append(queue, k)
    /\ UNCHANGED <<file, target, open, busy, dialog, drawn, notice, search, aside, inputBox, chat, perm, layered>>

SetAside(k) ==
    /\ open
    /\ busy = "opening"
    /\ Len(queue) < MaxQueued
    /\ (aside \/ queue = <<>>)
    /\ queue' = Append(queue, k)
    /\ aside' = TRUE
    /\ UNCHANGED <<file, target, open, busy, dialog, drawn, notice, search, inputBox, chat, perm, layered>>

Arrive(k) == ActNow(k) \/ Keep(k) \/ SetAside(k)

HandOver ==
    /\ open
    /\ TakesInput
    /\ queue # <<>>
    /\ Dispatch(Head(queue), Tail(queue))

Draw ==
    /\ open
    /\ dialog # "none"
    /\ ~drawn
    /\ drawn' = TRUE
    /\ UNCHANGED <<file, target, open, busy, dialog, notice, search, queue, aside, inputBox, chat, perm, layered>>

PermArrive ==
    /\ open
    /\ perm = "none"
    /\ perm' = "waiting"
    /\ UNCHANGED <<file, target, open, busy, dialog, drawn, notice, search, queue, aside, inputBox, chat, layered>>

ShowPerm ==
    /\ ~open
    /\ dialog = "none"
    /\ perm = "waiting"
    /\ perm' = "shown"
    /\ UNCHANGED <<file, target, open, busy, dialog, drawn, notice, search, queue, aside, inputBox, chat, layered>>

AnswerPerm ==
    /\ perm = "shown"
    /\ perm' = "none"
    /\ UNCHANGED <<file, target, open, busy, dialog, drawn, notice, search, queue, aside, inputBox, chat, layered>>

Next ==
    \/ OpenScreen
    \/ \E k \in Kinds : Arrive(k)
    \/ ArriveClosed
    \/ CheckEnd
    \/ SaveEnd
    \/ ReadEnd
    \/ Resolve
    \/ Draw
    \/ HandOver
    \/ PermArrive
    \/ ShowPerm
    \/ AnswerPerm

Spec ==
    /\ Init
    /\ [][Next]_vars
    /\ WF_vars(SaveEnd)
    /\ WF_vars(CheckEnd)
    /\ WF_vars(ReadEnd)
    /\ WF_vars(Resolve)
    /\ WF_vars(Draw)
    /\ WF_vars(HandOver)
    /\ WF_vars(ShowPerm)

ClosedIsIdle ==
    ~open => /\ busy = "idle"
             /\ dialog = "none"
             /\ queue = <<>>
             /\ notice = "empty"
             /\ search = FALSE

DialogsNotWhileBusy == dialog # "none" => busy = "idle"

TargetOnlyInFlow == (target = "none") <=> (dialog = "none" /\ busy # "save")

PermNotShownWhileOpen == open => perm # "shown"

NothingInChat == chat = FALSE

PermShownAtClose == ~open => perm # "waiting"

AsideOnlyWhileOpening ==
    /\ aside => (busy = "opening" /\ queue # <<>>)
    /\ drawn => dialog # "none"

SaveEnds == busy = "save" /\ busy' = "read"

Appended == Len(queue') = Len(queue) + 1 /\ SubSeq(queue', 1, Len(queue)) = queue

AsideDropped == aside /\ queue' = <<>> /\ dialog' # "none"

FileChangesOnlyOnSuccess ==
    [][file' # file => SaveEnds /\ notice' # "fail"]_vars

FailKeepsFile ==
    [][SaveEnds /\ notice' = "fail" => file' = file]_vars

NoCloseDuringSave ==
    [][open /\ ~open' => busy = "idle"]_vars

NoReopenWhileSave ==
    [][~open /\ open' => busy = "idle"]_vars

NotActedStep ==
    busy \in {"check", "save", "read"} =>
        (/\ open' = open
         /\ dialog' = dialog
         /\ search' = search
         /\ inputBox' = inputBox
         /\ (queue' = queue \/ Appended))

NotActedWhileBusy == [][NotActedStep]_vars

OpeningStep ==
    busy = "opening" =>
        (/\ open' = open
         /\ search' = search
         /\ inputBox' = inputBox
         /\ (queue' = queue \/ Appended \/ AsideDropped))

OpeningActsOnNothing == [][OpeningStep]_vars

QueueStep ==
    \/ queue' = queue
    \/ Appended
    \/ (queue # <<>> /\ queue' = Tail(queue))
    \/ AsideDropped
    \/ (queue # <<>> /\ queue' = <<>> /\ ~open' /\ (Len(queue) > 1 => (inputBox' \/ perm' = "shown")))

QueueInOrder == [][QueueStep]_vars

NoticeChangesOnlyAtEndOrClose ==
    [][notice' # notice => SaveEnds \/ (open /\ ~open')]_vars

KeptLeavesScreen ==
    Appended =>
        (/\ open' = open
         /\ busy' = busy
         /\ dialog' = dialog
         /\ drawn' = drawn
         /\ target' = target
         /\ search' = search
         /\ inputBox' = inputBox)

ShortenedOnce ==
    Len(queue') < Len(queue) =>
        (\/ queue' = Tail(queue)
         \/ AsideDropped
         \/ (~open' /\ queue' = <<>>))

NeverActedAndKept == [][KeptLeavesScreen /\ ShortenedOnce]_vars

OneActionAtATime ==
    [][busy' = "opening" /\ busy # "opening" => busy = "idle" /\ dialog = "none"]_vars

AsideNeverHandedToLaterScreen ==
    [][aside /\ dialog' # "none" => queue' = <<>>]_vars

KeptNotToUndrawn ==
    [][queue # <<>> /\ ~aside /\ queue' = Tail(queue) => dialog = "none" \/ drawn]_vars

CloseNeverAnswers == open /\ ~open' => (perm = "waiting" => perm' = "shown") /\ (perm = "none" => perm' = "none")

KeptNeverAnswers == [][CloseNeverAnswers]_vars

CloseKeepsText == open /\ ~open' /\ queue # <<>> /\ KeyIn(Tail(queue)) => inputBox'

KeptTextToDraft == [][CloseKeepsText]_vars

EverySaveEnds == [](busy = "save" => <>(busy # "save"))

EveryCheckEnds == [](busy = "check" => <>(busy # "check"))

Delivered == queue # <<>> /\ (queue' = Tail(queue) \/ (~open' /\ queue' = <<>>))

HeadDelivered == []<>(queue = <<>>) \/ []<><<Delivered>>_vars

AsideResolves == aside ~> ~aside

PermShownAfterClose == (perm = "waiting" /\ ~open /\ dialog = "none") ~> (perm = "shown")

=============================================================================

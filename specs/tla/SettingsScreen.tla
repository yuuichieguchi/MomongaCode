---------------------------- MODULE SettingsScreen ----------------------------
EXTENDS Naturals, Sequences

CONSTANTS MaxQueued

Values == {"Plain", "Confirm", "Unusable"}
Kinds == {"step", "enter", "esc", "ctrlc", "key", "move"}

VARIABLES file, target, open, busy, dialog, notice, search, queue, inputBox, chat, perm, layered

vars == <<file, target, open, busy, dialog, notice, search, queue, inputBox, chat, perm, layered>>

Targets(v) ==
    CASE v = "Plain" -> {"Confirm"}
      [] v = "Confirm" -> {"Plain"}
      [] v = "Unusable" -> {"Plain", "Confirm"}

BoundedSeq(S, n) == UNION {[1..k -> S] : k \in 0..n}

TypeOK ==
    /\ file \in Values
    /\ target \in {"none", "Plain", "Confirm"}
    /\ open \in BOOLEAN
    /\ busy \in {"idle", "check", "save"}
    /\ dialog \in {"none", "question", "saveTo"}
    /\ notice \in {"empty", "info", "fail"}
    /\ search \in BOOLEAN
    /\ queue \in BoundedSeq(Kinds, MaxQueued)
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
    /\ notice = "empty"
    /\ search = FALSE
    /\ queue = <<>>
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
    /\ UNCHANGED <<file, target, dialog, notice, search, queue, inputBox, chat, perm, layered>>

Arrive(k) ==
    /\ open
    /\ Len(queue) < MaxQueued
    /\ queue' = Append(queue, k)
    /\ UNCHANGED <<file, target, open, busy, dialog, notice, search, inputBox, chat, perm, layered>>

ArriveClosed ==
    /\ ~open
    /\ perm # "shown"
    /\ inputBox' = TRUE
    /\ UNCHANGED <<file, target, open, busy, dialog, notice, search, queue, chat, perm, layered>>

CheckEnd ==
    /\ busy = "check"
    /\ busy' = "idle"
    /\ UNCHANGED <<file, target, open, dialog, notice, search, queue, inputBox, chat, perm, layered>>

SaveSucceeds ==
    /\ busy = "save"
    /\ busy' = "idle"
    /\ target' = "none"
    /\ file' = target
    /\ notice' \in {"empty", "info"}
    /\ UNCHANGED <<open, dialog, search, queue, inputBox, chat, perm, layered>>

SaveOverridden ==
    /\ busy = "save"
    /\ layered
    /\ busy' = "idle"
    /\ target' = "none"
    /\ notice' = "info"
    /\ UNCHANGED <<file, open, dialog, search, queue, inputBox, chat, perm, layered>>

SaveFails ==
    /\ busy = "save"
    /\ busy' = "idle"
    /\ target' = "none"
    /\ notice' = "fail"
    /\ UNCHANGED <<file, open, dialog, search, queue, inputBox, chat, perm, layered>>

SaveEnd == SaveSucceeds \/ SaveOverridden \/ SaveFails

StartSave(t, rest) ==
    /\ busy' = "save"
    /\ dialog' = "none"
    /\ target' = t
    /\ queue' = rest
    /\ UNCHANGED <<file, open, notice, search, inputBox, chat, perm, layered>>

ShowDialog(d, t, rest) ==
    /\ dialog' = d
    /\ target' = t
    /\ queue' = rest
    /\ UNCHANGED <<file, open, busy, notice, search, inputBox, chat, perm, layered>>

CancelDialog(rest) == ShowDialog("none", "none", rest)

Ignore(rest) ==
    /\ queue' = rest
    /\ UNCHANGED <<file, target, open, busy, dialog, notice, search, inputBox, chat, perm, layered>>

ToInputBox(rest) ==
    /\ queue' = rest
    /\ inputBox' = TRUE
    /\ UNCHANGED <<file, target, open, busy, dialog, notice, search, chat, perm, layered>>

CloseScreen(rest) ==
    /\ open' = FALSE
    /\ notice' = "empty"
    /\ search' = FALSE
    /\ queue' = <<>>
    /\ IF perm = "waiting"
          THEN /\ perm' = "shown"
               /\ inputBox' = inputBox
          ELSE /\ perm' = perm
               /\ inputBox' = (inputBox \/ rest # <<>>)
    /\ UNCHANGED <<file, target, busy, dialog, chat, layered>>

AfterConfirm(t, rest) ==
    IF layered THEN ShowDialog("saveTo", t, rest) ELSE StartSave(t, rest)

StepValue(rest) ==
    \E t \in Targets(file) :
        IF t = "Confirm" THEN ShowDialog("question", t, rest) ELSE AfterConfirm(t, rest)

OnList(k, rest) ==
    CASE k \in {"step", "enter"} -> StepValue(rest)
      [] k = "esc" -> IF search
                      THEN /\ search' = FALSE
                           /\ queue' = rest
                           /\ UNCHANGED <<file, target, open, busy, dialog, notice, inputBox, chat, perm, layered>>
                      ELSE CloseScreen(rest)
      [] k = "ctrlc" -> CloseScreen(rest)
      [] k = "key" -> /\ search' = TRUE
                      /\ queue' = rest
                      /\ UNCHANGED <<file, target, open, busy, dialog, notice, inputBox, chat, perm, layered>>
      [] k = "move" -> Ignore(rest)

OnQuestion(k, rest) ==
    CASE k = "enter" -> \/ CancelDialog(rest)
                        \/ AfterConfirm(target, rest)
      [] k \in {"esc", "ctrlc"} -> CancelDialog(rest)
      [] k \in {"step", "move"} -> Ignore(rest)
      [] k = "key" -> ToInputBox(rest)

OnSaveTo(k, rest) ==
    CASE k = "enter" -> StartSave(target, rest)
      [] k \in {"esc", "ctrlc"} -> CancelDialog(rest)
      [] k \in {"step", "move"} -> Ignore(rest)
      [] k = "key" -> ToInputBox(rest)

Process ==
    /\ open
    /\ busy = "idle"
    /\ queue # <<>>
    /\ LET k == Head(queue)
           rest == Tail(queue)
       IN CASE dialog = "none" -> OnList(k, rest)
            [] dialog = "question" -> OnQuestion(k, rest)
            [] dialog = "saveTo" -> OnSaveTo(k, rest)

PermArrive ==
    /\ open
    /\ perm = "none"
    /\ perm' = "waiting"
    /\ UNCHANGED <<file, target, open, busy, dialog, notice, search, queue, inputBox, chat, layered>>

ShowPerm ==
    /\ ~open
    /\ dialog = "none"
    /\ perm = "waiting"
    /\ perm' = "shown"
    /\ UNCHANGED <<file, target, open, busy, dialog, notice, search, queue, inputBox, chat, layered>>

AnswerPerm ==
    /\ perm = "shown"
    /\ perm' = "none"
    /\ UNCHANGED <<file, target, open, busy, dialog, notice, search, queue, inputBox, chat, layered>>

Next ==
    \/ OpenScreen
    \/ \E k \in Kinds : Arrive(k)
    \/ ArriveClosed
    \/ CheckEnd
    \/ SaveEnd
    \/ Process
    \/ PermArrive
    \/ ShowPerm
    \/ AnswerPerm

Spec ==
    /\ Init
    /\ [][Next]_vars
    /\ WF_vars(SaveEnd)
    /\ WF_vars(CheckEnd)
    /\ WF_vars(Process)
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

SaveEnds == busy = "save" /\ busy' = "idle"

Appended == Len(queue') = Len(queue) + 1 /\ SubSeq(queue', 1, Len(queue)) = queue

FileChangesOnlyOnSuccess ==
    [][file' # file => SaveEnds /\ notice' # "fail"]_vars

FailKeepsFile ==
    [][SaveEnds /\ notice' = "fail" => file' = file]_vars

NoCloseDuringSave ==
    [][open /\ ~open' => busy = "idle"]_vars

NoReopenWhileSave ==
    [][~open /\ open' => busy = "idle"]_vars

NotActedWhileBusy ==
    [][busy # "idle" =>
         /\ open' = open
         /\ dialog' = dialog
         /\ search' = search
         /\ inputBox' = inputBox
         /\ (queue' = queue \/ Appended)]_vars

QueueInOrder ==
    [][\/ queue' = queue
       \/ Appended
       \/ (queue # <<>> /\ queue' = Tail(queue))
       \/ (queue # <<>> /\ queue' = <<>> /\ ~open' /\ (Len(queue) > 1 => inputBox' \/ perm' = "shown"))]_vars

NoticeChangesOnlyAtEndOrClose ==
    [][notice' # notice => SaveEnds \/ (open /\ ~open')]_vars

EverySaveEnds == [](busy = "save" => <>(busy # "save"))

EveryCheckEnds == [](busy = "check" => <>(busy # "check"))

Delivered == queue # <<>> /\ (queue' = Tail(queue) \/ (~open' /\ queue' = <<>>))

HeadDelivered == []<>(queue = <<>>) \/ []<><<Delivered>>_vars

PermShownAfterClose == (perm = "waiting" /\ ~open /\ dialog = "none") ~> (perm = "shown")

=============================================================================

-------------------------- MODULE PowerShellDecision --------------------------
EXTENDS Naturals, TLC

Modes == {"manual", "acceptEdits", "plan", "auto", "bypass"}
Commands == {"analysedNoRule", "allowRule", "askRulePosition", "askRuleIncidental",
             "denyRulePosition", "denyRuleIncidental", "unanalysable"}
Networks == {"none", "openAsk", "openAllow", "openDeny"}
PathKinds == {"ordinaryRead", "ordinaryWrite", "fileDeny", "fileAsk",
              "fileAskGoverning", "protected", "secret"}
Ordinary == {"ordinaryRead", "ordinaryWrite"}
Kinds == {"deny", "ask", "allow", "none"}
Sources == {"rule", "mode", "bypass", "protected", "mandate", "setting",
            "superseded", "operation", "none"}
Forms == {"none", "superseded", "coveredUndecided"}
Answerers == {"nobody", "classifier", "person", "runs", "pending"}

VARIABLES mode, mandate, form, command, governing, denyExists, askExists,
          allowCovers, network, paths, outcome

inputs == <<mode, mandate, form, command, governing, denyExists, askExists,
            allowCovers, network, paths>>
vars == <<inputs, outcome>>

Finding(k, s, h) == [kind |-> k, source |-> s, humanOnly |-> h]
NoFinding == Finding("none", "none", FALSE)
NoOutcome == [kind |-> "none", source |-> "none", humanOnly |-> FALSE, who |-> "pending"]

GoverningMatters(c, aEx) ==
    \/ c \in {"askRulePosition", "askRuleIncidental", "denyRuleIncidental"}
    \/ c = "unanalysable" /\ aEx

In == [mode |-> mode, mandate |-> mandate, form |-> form, command |-> command,
       governing |-> governing, denyExists |-> denyExists,
       askExists |-> askExists, allowCovers |-> allowCovers,
       network |-> network, paths |-> paths]

Primary(i) ==
    LET m == i.mode
        c == i.command
        byp == m = "bypass"
    IN CASE c = "denyRulePosition" -> Finding("deny", "rule", FALSE)
         [] c = "denyRuleIncidental" /\ byp -> Finding("deny", "rule", FALSE)
         [] c = "unanalysable" /\ i.denyExists ->
              IF byp THEN Finding("deny", "mode", FALSE)
                     ELSE Finding("ask", "mode", TRUE)
         [] c \in {"askRulePosition", "askRuleIncidental"} ->
              IF i.governing THEN Finding("ask", "rule", TRUE)
              ELSE IF byp THEN Finding("allow", "bypass", FALSE)
              ELSE Finding("ask", "rule", FALSE)
         [] c = "unanalysable" /\ i.askExists /\ i.governing -> Finding("ask", "mode", TRUE)
         [] c = "unanalysable" /\ i.askExists /\ ~byp -> Finding("ask", "mode", FALSE)
         [] c = "denyRuleIncidental" -> Finding("ask", "rule", i.governing)
         [] c = "allowRule" -> Finding("allow", "rule", FALSE)
         [] c = "unanalysable" /\ i.allowCovers -> Finding("allow", "rule", FALSE)
         [] byp -> Finding("allow", "bypass", FALSE)
         [] c = "analysedNoRule" ->
              IF i.mandate THEN Finding("ask", "mode", FALSE)
                           ELSE Finding("allow", "mode", FALSE)
         [] OTHER -> Finding("ask", "mode", FALSE)

ClassifierAsk(d) == d.kind = "ask" /\ d.source = "mode" /\ ~d.humanOnly

WithinMandate(i, d) ==
    IF i.mandate /\ ClassifierAsk(d) THEN Finding("deny", "mandate", FALSE) ELSE d

PathFinding(i, p) ==
    CASE p \in Ordinary -> NoFinding
      [] p = "fileDeny" -> Finding("deny", "rule", FALSE)
      [] p = "fileAsk" ->
           IF i.mode = "bypass" THEN NoFinding ELSE Finding("ask", "rule", FALSE)
      [] p = "fileAskGoverning" -> Finding("ask", "rule", TRUE)
      [] p = "protected" -> Finding("ask", "protected", TRUE)
      [] p = "secret" -> Finding("deny", "protected", FALSE)

Rank(d) ==
    CASE d.kind = "deny" -> 4
      [] d.kind = "ask" /\ d.source = "protected" -> 3
      [] d.kind = "ask" /\ ~ClassifierAsk(d) -> 2
      [] d.kind = "ask" -> 1
      [] OTHER -> 0

Strictest(i) ==
    LET p == Primary(i)
        found == {PathFinding(i, q) : q \in i.paths} \ {NoFinding}
        stricter == {f \in found : Rank(f) > Rank(p)}
    IN IF stricter = {} THEN p
       ELSE CHOOSE f \in stricter : \A g \in stricter : Rank(f) >= Rank(g)

WithNetwork(i, d) ==
    CASE d.kind = "deny" -> d
      [] i.network \in {"none", "openAllow"} -> d
      [] i.network = "openDeny" -> Finding("deny", "setting", FALSE)
      [] i.mode = "bypass" \/ d.kind # "allow" -> d
      [] OTHER -> Finding("ask", "mode", FALSE)

Unmandated(i) == WithNetwork(i, Strictest(i))

OrdinaryPath(i) == WithinMandate(i, Unmandated(i))

CoveredPath(i) ==
    LET decided == Unmandated(i)
    IN IF decided.kind = "deny" THEN decided
       ELSE Finding("ask", "operation", TRUE)

Decision(i) ==
    CASE i.mandate /\ i.form = "superseded" -> Finding("deny", "superseded", FALSE)
      [] i.mandate /\ i.form = "coveredUndecided" -> CoveredPath(i)
      [] OTHER -> OrdinaryPath(i)

Who(i, d) ==
    CASE d.kind = "deny" -> "nobody"
      [] d.kind = "ask" /\ i.mode = "auto" /\ ClassifierAsk(d) -> "classifier"
      [] d.kind = "ask" -> "person"
      [] OTHER -> "runs"

Final(i) ==
    LET d == Decision(i)
    IN [kind |-> d.kind, source |-> d.source, humanOnly |-> d.humanOnly,
        who |-> Who(i, d)]

Init ==
    /\ mode \in Modes
    /\ mandate \in BOOLEAN
    /\ form \in (IF mandate THEN Forms ELSE {"none"})
    /\ command \in Commands
    /\ askExists \in (IF command = "unanalysable" THEN BOOLEAN ELSE {FALSE})
    /\ denyExists \in (IF command = "unanalysable" THEN BOOLEAN ELSE {FALSE})
    /\ allowCovers \in (IF command = "unanalysable" THEN BOOLEAN ELSE {FALSE})
    /\ governing \in (IF GoverningMatters(command, askExists) THEN BOOLEAN ELSE {FALSE})
    /\ network \in Networks
    /\ paths \in SUBSET PathKinds
    /\ outcome = NoOutcome

Done == outcome.who # "pending"

Decide ==
    /\ ~Done
    /\ outcome' = Final(In)
    /\ UNCHANGED inputs

Terminated == Done /\ UNCHANGED vars

Next == Decide \/ Terminated

Spec == Init /\ [][Next]_vars

TypeOK ==
    /\ mode \in Modes
    /\ mandate \in BOOLEAN
    /\ form \in Forms
    /\ command \in Commands
    /\ governing \in BOOLEAN
    /\ denyExists \in BOOLEAN
    /\ askExists \in BOOLEAN
    /\ allowCovers \in BOOLEAN
    /\ network \in Networks
    /\ paths \subseteq PathKinds
    /\ outcome \in [kind : Kinds, source : Sources, humanOnly : BOOLEAN, who : Answerers]

HardDeny ==
    \/ command = "denyRulePosition"
    \/ paths \cap {"fileDeny", "secret"} # {}
    \/ network = "openDeny"

RuleAsk ==
    \/ command \in {"askRulePosition", "askRuleIncidental"}
    \/ command = "denyRuleIncidental" /\ mode # "bypass"
    \/ paths \cap {"fileAsk", "fileAskGoverning", "protected"} # {}

DenyWins == Done /\ HardDeny => outcome.who = "nobody"

RuleAskToPerson ==
    Done /\ mode = "auto" /\ RuleAsk /\ outcome.kind # "deny" => outcome.who = "person"

UnanalysableToClassifier ==
    (/\ Done
     /\ mode = "auto"
     /\ command = "unanalysable"
     /\ ~denyExists
     /\ ~RuleAsk
     /\ ~allowCovers
     /\ ~mandate
     /\ network # "openAsk"
     /\ ~HardDeny
     /\ ~(askExists /\ governing))
    => outcome.who = "classifier"

UnanalysableUnderDenyToPerson ==
    Done /\ command = "unanalysable" /\ denyExists /\ mode # "bypass" /\ outcome.kind # "deny"
    => outcome.who = "person"

NoRuleRuns ==
    (/\ Done
     /\ command = "analysedNoRule"
     /\ ~mandate
     /\ paths \subseteq Ordinary
     /\ network \in {"none", "openAllow"}
     /\ mode # "bypass")
    => outcome.who = "runs"

OrdinaryPathsSilent ==
    \A s \in SUBSET Ordinary :
        Final([In EXCEPT !.paths = (paths \ Ordinary) \cup s]) = Final(In)

MandateContract ==
    Done /\ mandate /\ mode # "bypass" =>
        /\ outcome.who # "classifier"
        /\ outcome.who = "runs" => outcome.source = "rule"

PlanEqualsManual ==
    mode = "plan" => Final(In) = Final([In EXCEPT !.mode = "manual"])

AnalysedNeverAsksWithoutCause ==
    Done /\ command # "unanalysable" /\ outcome.kind = "ask"
    => RuleAsk \/ network = "openAsk" \/ (mandate /\ form = "coveredUndecided")

MandateOperationToPerson ==
    Done /\ mandate /\ form = "coveredUndecided" /\ outcome.kind # "deny"
    => outcome.who = "person"

ProtectedShown ==
    (/\ Done
     /\ "protected" \in paths
     /\ ~HardDeny
     /\ ~(mandate /\ form = "coveredUndecided")
     /\ outcome.kind # "deny")
    => outcome.source = "protected" /\ outcome.humanOnly

OutcomeIsDecision == Done => outcome = Final(In)
=============================================================================

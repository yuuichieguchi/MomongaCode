import { BOT_MANAGE_TOOL_NAME } from './bot.ts';
import { FACTORY_MANAGE_TOOL_NAME } from './factory.ts';

export const READ_TOOL_NAME = 'Read';

export const WRITE_TOOL_NAME = 'Write';

export const EDIT_TOOL_NAME = 'Edit';

export const GLOB_TOOL_NAME = 'Glob';

export const GREP_TOOL_NAME = 'Grep';

export const PATH_TOOL_NAMES = [READ_TOOL_NAME, WRITE_TOOL_NAME, EDIT_TOOL_NAME, GLOB_TOOL_NAME, GREP_TOOL_NAME] as const;

export const COMMAND_TOOL_NAME = 'Bash';

export const BASH_OUTPUT_TOOL_NAME = 'BashOutput';

export const KILL_BASH_TOOL_NAME = 'KillBash';

export const READ_OUTPUT_TOOL_NAME = 'ReadOutput';

export const JOB_WATCH_TOOL_NAME = 'JobWatch';

export const UPDATE_PLAN_TOOL_NAME = 'UpdatePlan';

export const ASK_USER_QUESTION_TOOL_NAME = 'AskUserQuestion';

export const WEB_FETCH_TOOL_NAME = 'WebFetch';

export const WEB_SEARCH_TOOL_NAME = 'WebSearch';

export const LSP_TOOL_NAME = 'LSP';

export const ENTER_PLAN_MODE_TOOL_NAME = 'EnterPlanMode';

export const EXIT_PLAN_MODE_TOOL_NAME = 'ExitPlanMode';

export const OPERATION_RULE_TOOLS = ['GitBranch', 'GitStage', 'GitCommit', 'GitFetch', 'GitUpdate', 'GitPush', 'PullRequestStatus', 'PullRequestComments', 'PullRequestCreate', 'PullRequestMerge', 'PullRequestComment', 'IssueRead', 'IssueComment'] as const;

export const BUILTIN_TOOL_NAMES = [...PATH_TOOL_NAMES, COMMAND_TOOL_NAME, BASH_OUTPUT_TOOL_NAME, KILL_BASH_TOOL_NAME, READ_OUTPUT_TOOL_NAME, JOB_WATCH_TOOL_NAME, UPDATE_PLAN_TOOL_NAME, ASK_USER_QUESTION_TOOL_NAME, WEB_FETCH_TOOL_NAME, WEB_SEARCH_TOOL_NAME, LSP_TOOL_NAME, ENTER_PLAN_MODE_TOOL_NAME, EXIT_PLAN_MODE_TOOL_NAME] as const;

export const POWERSHELL_TOOL_NAME = 'PowerShell';

export const MEMORY_SAVE_TOOL_NAME = 'MemorySave';

export const MEMORY_SEARCH_TOOL_NAME = 'MemorySearch';

export const HISTORY_SEARCH_TOOL_NAME = 'HistorySearch';

export const HISTORY_READ_TOOL_NAME = 'HistoryRead';

export const RULE_PROPOSE_TOOL_NAME = 'RulePropose';

export const AGENT_TOOL_NAME = 'Agent';

export const LOAD_TOOLS_TOOL_NAME = 'LoadTools';

export const ACTIVATE_SKILL_TOOL_NAME = 'activate_skill';

export const LIST_SESSIONS_TOOL_NAME = 'ListSessions';

export const SEND_MESSAGE_TOOL_NAME = 'SendMessage';

export const COMPUTER_OBSERVE_TOOL_NAME = 'ComputerObserve';

export const COMPUTER_ACT_TOOL_NAME = 'ComputerAct';

export const COMPUTER_VERIFY_TOOL_NAME = 'ComputerVerify';

export const TRACE_ATTEST_TOOL_NAME = 'TraceAttest';

export const SKILL_EVOLVE_TOOL_NAME = 'SkillEvolve';

export const POLICY_VERIFY_TOOL_NAME = 'PolicyVerify';

export const SANDBOX_CHECK_TOOL_NAME = 'SandboxCheck';

export const SKILL_INSPECT_TOOL_NAME = 'SkillInspect';

export const TRACE_INSPECT_TOOL_NAME = 'TraceInspect';

export const COST_INSPECT_TOOL_NAME = 'CostInspect';

export const MEMORY_VERIFY_TOOL_NAME = 'MemoryVerify';

export const SESSION_FORK_TOOL_NAME = 'SessionFork';

export const WORKTREE_MANAGE_TOOL_NAME = 'WorktreeManage';

export const MCP_INSPECT_TOOL_NAME = 'McpInspect';

export const ADVISOR_CONSULT_TOOL_NAME = 'AdvisorConsult';

export const CODE_GRAPH_TOOL_NAME = 'CodeGraph';

export const ORACLE_CHECK_TOOL_NAME = 'OracleCheck';

export const APP_PROOF_TOOL_NAME = 'AppProof';

export const SETTINGS_MANAGE_TOOL_NAME = 'SettingsManage';

export const TOOL_NAMES: readonly string[] = [
  ...BUILTIN_TOOL_NAMES,
  POWERSHELL_TOOL_NAME,
  ...OPERATION_RULE_TOOLS,
  MEMORY_SAVE_TOOL_NAME,
  MEMORY_SEARCH_TOOL_NAME,
  HISTORY_SEARCH_TOOL_NAME,
  HISTORY_READ_TOOL_NAME,
  RULE_PROPOSE_TOOL_NAME,
  AGENT_TOOL_NAME,
  LOAD_TOOLS_TOOL_NAME,
  ACTIVATE_SKILL_TOOL_NAME,
  LIST_SESSIONS_TOOL_NAME,
  SEND_MESSAGE_TOOL_NAME,
  COMPUTER_OBSERVE_TOOL_NAME,
  COMPUTER_ACT_TOOL_NAME,
  COMPUTER_VERIFY_TOOL_NAME,
  TRACE_ATTEST_TOOL_NAME,
  SKILL_EVOLVE_TOOL_NAME,
  POLICY_VERIFY_TOOL_NAME,
  SANDBOX_CHECK_TOOL_NAME,
  SKILL_INSPECT_TOOL_NAME,
  TRACE_INSPECT_TOOL_NAME,
  COST_INSPECT_TOOL_NAME,
  MEMORY_VERIFY_TOOL_NAME,
  SESSION_FORK_TOOL_NAME,
  WORKTREE_MANAGE_TOOL_NAME,
  MCP_INSPECT_TOOL_NAME,
  ADVISOR_CONSULT_TOOL_NAME,
  CODE_GRAPH_TOOL_NAME,
  ORACLE_CHECK_TOOL_NAME,
  APP_PROOF_TOOL_NAME,
  SETTINGS_MANAGE_TOOL_NAME,
  BOT_MANAGE_TOOL_NAME,
  FACTORY_MANAGE_TOOL_NAME,
];

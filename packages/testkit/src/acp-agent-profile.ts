export const TEST_AGENT_PROFILE_ID = 'test-agent';

export const testAgentProfileData = (): Record<string, unknown> => ({
  id: TEST_AGENT_PROFILE_ID,
  adapter: 'acp-agent',
  displayName: 'Test Agent',
  loginLabel: 'Use Test Agent',
  messages: {
    pickerLabel: 'Test Agent (subscription)',
    description: 'Runs each session in the local Test Agent program.',
    planInUseLabel: 'Using Test Agent plan',
    signInRequiredMessage: 'Not signed in to Test Agent',
    inviteTitle: 'Use your Test Agent plan in this app.',
  },
  acpAgent: {
    command: 'test-agent-program-never-started',
    args: ['acp'],
    installText: 'Install the Test Agent program.',
    signInText: 'Sign in with the Test Agent program itself.',
  },
  targetDefaults: { billing: 'plan' },
});

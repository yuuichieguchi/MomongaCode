export class WindowsCommandLineError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'WindowsCommandLineError';
  }
}

const NEEDS_QUOTES = /[ \t"]/;

const programOf = (program: string): string => {
  if (program.includes('"')) throw new WindowsCommandLineError(`the program ${program} holds a double quote, which a Windows command line cannot pass in a program name`);
  if (program.endsWith('\\')) throw new WindowsCommandLineError(`the program ${program} ends with a backslash, which a Windows command line cannot pass in a program name`);
  return program === '' || NEEDS_QUOTES.test(program) ? `"${program}"` : program;
};

const argumentOf = (argument: string): string => {
  if (argument !== '' && !NEEDS_QUOTES.test(argument)) return argument;
  const escaped = argument.replace(/(\\*)"/g, (_match, backslashes: string) => `${backslashes}${backslashes}\\"`).replace(/(\\+)$/, '$1$1');
  return `"${escaped}"`;
};

export const windowsCommandLineOf = (argv: readonly string[]): string => {
  const [program, ...rest] = argv;
  if (program === undefined) throw new WindowsCommandLineError('the command has no program, so no Windows command line can be built');
  const withNul = argv.find((argument) => argument.includes('\0'));
  if (withNul !== undefined) throw new WindowsCommandLineError(`the argument ${JSON.stringify(withNul)} holds a NUL character, which a Windows command line cannot pass`);
  return [programOf(program), ...rest.map(argumentOf)].join(' ');
};

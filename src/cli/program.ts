// SPDX-License-Identifier: Apache-2.0
// Copyright 2024-2026 Lukasz Krzemien (biuro@softspark.eu)
// Source: https://github.com/softspark/teams-mcp

import { Command, CommanderError } from 'commander';

import { openBrowser } from '../auth/browser.js';
import { isTeamsMcpError } from '../errors/index.js';
import { Runtime } from '../operations/runtime.js';
import { serve } from '../server.js';
import { VERSION } from '../version.js';
import { registerLiveCommands } from './commands/live.js';
import { registerProfileCommands } from './commands/profile.js';
import { registerSignInCommands } from './commands/sign-in.js';

/** What the commands touch outside this package; tests replace it. */
export interface CliContext {
  readonly runtime: Runtime;
  readonly print: (line: string) => void;
  readonly printError: (line: string) => void;
  readonly openBrowser: (url: string) => Promise<boolean>;
  readonly serve: (runtime: Runtime) => Promise<void>;
  /** Asked after each round of `watch`. */
  readonly keepWatching: () => boolean;
}

function defaultContext(): CliContext {
  return {
    runtime: new Runtime(),
    print: (line) => void process.stdout.write(`${line}\n`),
    printError: (line) => void process.stderr.write(`${line}\n`),
    openBrowser: (url) => openBrowser(url),
    serve: (runtime) => serve(runtime),
    keepWatching: () => true,
  };
}

function createProgram(context: CliContext, setExitCode: (code: number) => void): Command {
  const program = new Command('teams-mcp')
    .description('MCP server for Microsoft Teams. Without a command it serves over stdin and stdout.')
    .version(VERSION)
    .exitOverride()
    .configureOutput({
      writeOut: (text) => context.print(text.trimEnd()),
      writeErr: (text) => context.printError(text.trimEnd()),
    })
    .action(() => context.serve(context.runtime));
  program
    .command('serve')
    .description('Start the MCP server (default)')
    .action(() => context.serve(context.runtime));
  registerSignInCommands(program, context, setExitCode);
  registerProfileCommands(program, context);
  registerLiveCommands(program, context, setExitCode);
  return program;
}

/** Runs one command line and returns the exit code. */
export async function runCli(argv: readonly string[], context: CliContext = defaultContext()): Promise<number> {
  let exitCode = 0;
  try {
    await createProgram(context, (code) => (exitCode = code)).parseAsync([...argv]);
    return exitCode;
  } catch (error) {
    // Commander has already printed its own message, also for --help and --version.
    if (error instanceof CommanderError) return error.exitCode;
    if (isTeamsMcpError(error)) {
      context.printError(`${error.code}: ${error.message}`);
      return 1;
    }
    context.printError(`Unexpected failure: ${error instanceof Error ? error.name : 'unknown'}`);
    return 1;
  }
}

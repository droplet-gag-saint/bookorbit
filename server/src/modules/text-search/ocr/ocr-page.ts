import { spawn } from 'child_process';

/** Longest side of the picture a page is read from: enough for small print, and it bounds memory whatever the page size. */
const IMAGE_LONG_SIDE_PX = 3000;
const STEP_TIMEOUT_MS = 3 * 60 * 1000;
/** A word cut at the end of a line whose hyphen was read as = or ~, or with stray marks after it, such as a speck on the page. */
const SMUDGED_HYPHEN = /(?<=\p{L})[-\u2010=~][^\p{L}\p{N}\n]*(?=\n[ \t]*\p{Ll})/gu;

/** Runs a program at the lowest priority on one core, and gives what it printed. */
function run(program: string, args: string[], signal: AbortSignal, input?: Buffer): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const child = spawn('nice', ['-n', '19', program, ...args], {
      signal,
      timeout: STEP_TIMEOUT_MS,
      killSignal: 'SIGKILL',
      stdio: ['pipe', 'pipe', 'ignore'],
      env: { ...process.env, OMP_THREAD_LIMIT: '1' },
    });
    const output: Buffer[] = [];
    child.stdout.on('data', (chunk: Buffer) => output.push(chunk));
    // A program that stops early closes its input; its exit code says why.
    child.stdin.on('error', () => undefined);
    child.on('error', reject);
    child.on('close', (code) => (code === 0 ? resolve(Buffer.concat(output)) : reject(new Error(`${program} exited with code ${code}`))));
    child.stdin.end(input);
  });
}

/** The languages Tesseract has data for here; none when it is not installed. */
export async function installedOcrLanguages(signal: AbortSignal): Promise<string[]> {
  try {
    const listed = (await run('tesseract', ['--list-langs'], signal)).toString('utf8');
    return listed.split('\n').slice(1).filter(Boolean);
  } catch {
    return [];
  }
}

/** Leaves a plain hyphen where a line ends in the middle of a word, so the word is joined back up like in any other PDF. */
export function mendHyphens(text: string): string {
  return text.replace(SMUDGED_HYPHEN, '-');
}

/** The text in the picture of one page of a PDF, counted from 1. The file is only ever read. */
export async function readPageByOcr(absolutePath: string, page: number, languages: string, signal: AbortSignal): Promise<string> {
  const at = String(page);
  const image = await run('pdftoppm', ['-f', at, '-l', at, '-scale-to', String(IMAGE_LONG_SIDE_PX), '-gray', absolutePath], signal);
  const text = (await run('tesseract', ['stdin', 'stdout', '-l', languages], signal, image)).toString('utf8');
  return mendHyphens(text.replaceAll('\f', '').trim());
}

import type { JobContext } from '../../context';

export type PdfInfo =
  | {
      kind: 'ok';
      /** Opens without a password but restricts printing, copying or editing. */
      restricted: boolean;
      /** Carries a digital signature, which any rewrite invalidates. */
      signed: boolean;
    }
  /** Needs a password to open. */
  | { kind: 'locked' }
  /** Damaged, or not a PDF. */
  | { kind: 'unreadable' };

// Exit codes of `qpdf --requires-password`.
const NEEDS_PASSWORD = 0;
const NOT_ENCRYPTED = 2; // also what any failure to read the file looks like
const OPENS_AS_IS = 3;

interface AcroformJson {
  acroform?: { fields?: Array<{ fieldtype?: string; value?: unknown }> };
}

/** True when the form has a signature field that has actually been signed. */
function hasSignature(json: string): boolean {
  try {
    const parsed = JSON.parse(json) as AcroformJson;
    return (parsed.acroform?.fields ?? []).some(
      (field) => field.fieldtype === '/Sig' && field.value !== null && field.value !== undefined,
    );
  } catch {
    // An unparseable answer must not stop a compression that would otherwise work.
    return false;
  }
}

/** What qpdf can tell about a PDF before anything is done to it. */
export async function inspectPdf(qpdf: string, file: string, ctx: JobContext): Promise<PdfInfo> {
  const probe = await ctx.exec(qpdf, ['--requires-password', file]);
  if (probe.code === NEEDS_PASSWORD) return { kind: 'locked' };
  if (probe.code === NOT_ENCRYPTED && probe.stderr.trim() !== '') return { kind: 'unreadable' };
  if (probe.code !== NOT_ENCRYPTED && probe.code !== OPENS_AS_IS) return { kind: 'unreadable' };

  const form = await ctx.exec(qpdf, ['--json=2', '--json-key=acroform', file], {
    maxOutputBytes: 32 * 1024 * 1024,
  });
  return {
    kind: 'ok',
    restricted: probe.code === OPENS_AS_IS,
    signed: (form.code === 0 || form.code === 3) && hasSignature(form.stdout),
  };
}

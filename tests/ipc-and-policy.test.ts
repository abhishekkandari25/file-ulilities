import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { describe, expect, it } from 'vitest';
import { DEFAULT_OUTPUT_RULES, OutputRulesSchema } from '@shared/output-rules';
import { TOOLS } from '@shared/tools';
import { acceptsExtension } from '@shared/tools/types';
import { Args } from '../src/main/ipc/schemas';
import { isAllowedUrl, isAppPageUrl, type UrlPolicy } from '../src/main/url-policy';

describe('IPC argument schemas', () => {
  it('accepts well-formed calls', () => {
    expect(Args.queueAdd.safeParse(['images', ['C:\\a.jpg']]).success).toBe(true);
    expect(Args.moveTo.safeParse(['images-to-pdf', 'job-1', 0]).success).toBe(true);
    expect(Args.sort.safeParse(['images-to-pdf', 'name-asc']).success).toBe(true);
    expect(Args.batchStart.safeParse(['images', {}, DEFAULT_OUTPUT_RULES]).success).toBe(true);
    expect(Args.openLink.safeParse(['releases']).success).toBe(true);
  });

  it('rejects unknown tools, wrong shapes and extra arguments', () => {
    expect(Args.queueAdd.safeParse(['nope', []]).success).toBe(false);
    expect(Args.queueAdd.safeParse(['images', 'C:\\a.jpg']).success).toBe(false);
    expect(Args.queueAdd.safeParse(['images', [42]]).success).toBe(false);
    expect(Args.moveTo.safeParse(['images', 'job-1', -1]).success).toBe(false);
    expect(Args.moveTo.safeParse(['images', 'job-1', 1.5]).success).toBe(false);
    expect(Args.sort.safeParse(['images', 'by-size']).success).toBe(false);
    expect(Args.tool.safeParse(['images', 'extra']).success).toBe(false);
    expect(Args.none.safeParse(['unexpected']).success).toBe(false);
  });

  it('only lets known link keys through, never URLs', () => {
    expect(Args.openLink.safeParse(['https://example.com']).success).toBe(false);
  });

  it('rejects output rules that could escape the intended folder', () => {
    const accepts = (patch: object) =>
      OutputRulesSchema.safeParse({ ...DEFAULT_OUTPUT_RULES, ...patch }).success;
    expect(accepts({ subfolderName: '..' })).toBe(false);
    expect(accepts({ subfolderName: 'a\\b' })).toBe(false);
    expect(accepts({ subfolderName: '' })).toBe(false);
    expect(accepts({ prefix: '../' })).toBe(false);
    expect(accepts({ suffix: 'x:y' })).toBe(false);
    expect(accepts({ unknownKey: true })).toBe(false);
    expect(accepts({ suffix: '-small' })).toBe(true);
  });
});

describe('tool manifests', () => {
  it.each(Object.values(TOOLS))('$id: defaults and presets satisfy its own schema', (tool) => {
    expect(tool.optionsSchema.safeParse(tool.defaults).success).toBe(true);
    for (const preset of tool.presets) {
      expect(tool.optionsSchema.safeParse(preset.options).success).toBe(true);
    }
  });

  it.each(Object.values(TOOLS))('$id: takes every file, or a list of extensions', (tool) => {
    if (tool.accepts === 'any') return;
    expect(tool.accepts.length).toBeGreaterThan(0);
    for (const ext of tool.accepts) expect(ext).toMatch(/^\.[a-z0-9]+$/);
    expect(new Set(tool.accepts).size).toBe(tool.accepts.length);
  });

  it('matches extensions whatever their case, and every one for a tool that takes any', () => {
    expect(acceptsExtension(['.pdf'], '.PDF')).toBe(true);
    expect(acceptsExtension(['.pdf'], '.pdfx')).toBe(false);
    expect(acceptsExtension(['.pdf'], '')).toBe(false);
    expect(acceptsExtension('any', '.anything')).toBe(true);
    expect(acceptsExtension('any', '')).toBe(true);
  });
});

describe('URL policy', () => {
  const rendererDir = join(process.cwd(), 'out', 'renderer');
  const inside = pathToFileURL(join(rendererDir, 'assets', 'index.js')).href;
  const outside = pathToFileURL(join(process.cwd(), 'secret.txt')).href;
  const prod: UrlPolicy = { rendererDir, devOrigin: null, allowDevtools: false };
  const dev: UrlPolicy = { rendererDir, devOrigin: 'http://localhost:5173', allowDevtools: true };

  it('allows only the app’s own files in production', () => {
    expect(isAllowedUrl(inside, prod)).toBe(true);
    expect(isAllowedUrl(outside, prod)).toBe(false);
    expect(isAllowedUrl('https://example.com/', prod)).toBe(false);
    expect(isAllowedUrl('http://localhost:5173/', prod)).toBe(false);
    expect(isAllowedUrl('wss://example.com/', prod)).toBe(false);
    expect(isAllowedUrl('devtools://devtools/bundled/x.js', prod)).toBe(false);
    expect(isAllowedUrl('not a url', prod)).toBe(false);
  });

  it('does not let a sibling folder with a shared prefix through', () => {
    const sibling = pathToFileURL(join(process.cwd(), 'out', 'renderer-evil', 'x.js')).href;
    expect(isAllowedUrl(sibling, prod)).toBe(false);
  });

  it('additionally allows the dev server in development, and nothing else remote', () => {
    expect(isAllowedUrl('http://localhost:5173/src/main.tsx', dev)).toBe(true);
    expect(isAllowedUrl('ws://localhost:5173/', dev)).toBe(true);
    expect(isAllowedUrl('http://localhost:9999/', dev)).toBe(false);
    expect(isAllowedUrl('https://example.com/', dev)).toBe(false);
  });

  it('treats only the app page as a trusted IPC sender', () => {
    expect(isAppPageUrl(inside, prod)).toBe(true);
    expect(isAppPageUrl(outside, prod)).toBe(false);
    expect(isAppPageUrl('data:text/html,<p>x</p>', prod)).toBe(false);
    expect(isAppPageUrl('http://localhost:5173/', dev)).toBe(true);
    expect(isAppPageUrl('http://localhost:5173/', prod)).toBe(false);
  });
});

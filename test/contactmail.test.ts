// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// the Vercel function is plain ESM without type declarations: import it through a path variable
const contactPath = '../api/contact.js';
const { default: handler } = await import(/* @vite-ignore */ contactPath) as { default: (req: unknown, res: unknown) => Promise<unknown> };

/** The form's email as it really leaves, through the real `resend` package: only the network is made up here. */
const network = vi.fn<(url: string, init: RequestInit) => Promise<Response>>();
const send = async (body: Record<string, string>) => {
  const res = { code: 0, out: null as unknown, setHeader: () => undefined, status(c: number) { this.code = c; return this; }, json(o: unknown) { this.out = o; return this; } };
  await handler({ method: 'POST', headers: {}, body }, res);
  return res;
};
const enquiry = { name: 'Ada', email: 'ada@example.com', message: 'A booking app for two clinics' };

beforeEach(() => {
  vi.stubGlobal('fetch', network);
  vi.stubEnv('RESEND_API_KEY', 're_test');
  vi.stubEnv('VITE_TURNSTILE_SITE_KEY', '');
  vi.stubEnv('TURNSTILE_SECRET_KEY', '');
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
});
afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs(); vi.restoreAllMocks(); network.mockReset(); });

describe('the email itself', () => {
  it('goes out once, to NovaEdge, with the visitor to reply to', async () => {
    network.mockResolvedValue(new Response(JSON.stringify({ id: 'sent-1' }), { status: 200 }));
    expect(await send(enquiry)).toMatchObject({ code: 200, out: { success: true } });
    expect(network).toHaveBeenCalledTimes(1);
    const [url, init] = network.mock.calls[0];
    expect(url).toBe('https://api.resend.com/emails');
    expect(init.method).toBe('POST');
    expect(new Headers(init.headers).get('authorization')).toBe('Bearer re_test');
    const mail = JSON.parse(init.body as string) as Record<string, unknown>;
    expect(mail).toMatchObject({ reply_to: 'ada@example.com', subject: 'New website enquiry from Ada' });
    expect(mail.to).toHaveLength(1);
    expect(mail.text).toContain(enquiry.message);
    expect(mail.html).toContain(enquiry.message);
  });

  it('tells the visitor when it was refused, or the service cannot be reached', async () => {
    network.mockResolvedValueOnce(new Response(JSON.stringify({ statusCode: 422, name: 'validation_error', message: 'no' }), { status: 422 }));
    expect((await send(enquiry)).code).toBe(502);
    network.mockRejectedValueOnce(new TypeError('fetch failed'));
    expect((await send(enquiry)).code).toBe(502);
  });
});

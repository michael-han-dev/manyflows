import { execFileSync } from 'node:child_process';
import { createHmac, randomUUID } from 'node:crypto';
import { readdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { expect, test, type APIRequestContext } from '@playwright/test';
import { z } from 'zod';
import { defaultCampaign } from '../../src/shared/domain';

const accountsSchema = z.object({ accounts: z.array(z.object({ id: z.string(), status: z.string(), mode: z.string() })) });

async function deliverWebhook(request: APIRequestContext, entry: unknown) {
  const raw = JSON.stringify({ object: 'instagram', entry: [entry] });
  const signature = createHmac('sha256', 'e2e-meta-secret').update(raw).digest('hex');
  const response = await request.post('/webhooks/instagram', { data: raw, headers: { 'content-type': 'application/json', 'x-hub-signature-256': `sha256=${signature}` } });
  expect(response.ok(), await response.text()).toBeTruthy();
}

async function login(request: APIRequestContext) {
  expect((await request.post('/api/login', { data: { password: 'e2e-local-password' } })).ok()).toBeTruthy();
}

async function state(request: APIRequestContext) {
  const response = await request.get('/api/accounts/connect', { maxRedirects: 0 });
  expect(response.status()).toBe(302);
  const url = new URL(response.headers().location);
  expect(url.origin + url.pathname).toBe('https://www.facebook.com/dialog/oauth');
  expect(url.searchParams.get('client_id')).toBe('example_meta_app');
  expect(url.searchParams.get('config_id')).toBe('example_login_config');
  expect(url.searchParams.get('redirect_uri')).toBe('http://127.0.0.1:8788/auth/instagram/callback');
  expect(url.searchParams.get('response_type')).toBe('code');
  const signed = url.searchParams.get('state');
  expect(signed).toBeTruthy();
  return signed ?? '';
}

async function callback(request: APIRequestContext, signed: string, params: Record<string, string>) {
  return request.get('/auth/instagram/callback', { params: { state: signed, ...params }, maxRedirects: 0 });
}

async function connect(request: APIRequestContext, scenario: string) {
  const response = await callback(request, await state(request), { code: `example_${scenario}` });
  expect(response.status(), await response.text()).toBe(302);
  return new URL(response.headers().location).searchParams.get('connection');
}

async function accounts(request: APIRequestContext) {
  const response = await request.get('/api/bootstrap');
  expect(response.ok()).toBeTruthy();
  return accountsSchema.parse(await response.json()).accounts.filter(account => account.mode === 'live');
}

function database(sql: string) {
  const directory = resolve('.wrangler/e2e-state/v3/d1/miniflare-D1DatabaseObject');
  const [file, ...other] = readdirSync(directory).filter(name => name.endsWith('.sqlite') && name !== 'metadata.sqlite');
  if (!file || other.length) throw new Error('Expected one local D1 database');
  return execFileSync('sqlite3', ['-json', resolve(directory, file), sql], { encoding: 'utf8' });
}

test.beforeEach(() => { database("DELETE FROM settings WHERE key='clock'"); });

test('signed login state is bound to the owner session and consumed on cancellation', async ({ request, playwright }) => {
  await login(request);
  const other = await playwright.request.newContext({ baseURL: 'http://127.0.0.1:8788' });
  try {
    await login(other);
    const signed = await state(request);
    expect((await callback(other, signed, { code: 'example_success' })).status()).toBe(403);
    const cancelled = await callback(request, signed, { error: 'access_denied', error_description: 'example private cancellation' });
    expect(cancelled.status()).toBe(302);
    expect(new URL(cancelled.headers().location).searchParams.get('connection')).toBe('cancelled');
    expect(cancelled.headers().location).not.toContain('example private cancellation');
    expect((await callback(request, signed, { code: 'example_success' })).status()).toBe(400);
  } finally {
    await other.dispose();
  }
});

test('shared business grant reconciles discovery, failures, expiry and revocation', async ({ request }) => {
  await login(request);
  expect(await connect(request, 'success')).toBe('connected');
  expect(await accounts(request)).toMatchObject([{ id: 'example_ig_1', status: 'connected' }, { id: 'example_ig_2', status: 'connected' }]);
  const campaignResponse = await request.post('/api/campaigns', { data: defaultCampaign('example_ig_1') });
  expect(campaignResponse.status()).toBe(201);
  const campaign = z.object({ id: z.string() }).parse(await campaignResponse.json());
  expect((await request.post(`/api/campaigns/${campaign.id}/publish`)).ok()).toBeTruthy();
  const commentAt = Date.now();
  const tick = async (now: number) => {
    expect((await request.post('/api/demo/tick', { data: { now } })).ok()).toBeTruthy();
  };
  await tick(commentAt);
  const webhook = JSON.stringify({ object: 'instagram', entry: [{ id: 'example_ig_1', changes: [{ field: 'comments', value: { id: 'example_comment', from: { id: 'example_sender', username: 'example_reader' }, media: { id: 'example_media' }, text: 'GUIDE' } }] }] });
  const signature = createHmac('sha256', 'e2e-meta-secret').update(webhook).digest('hex');
  expect((await request.post('/webhooks/instagram', { data: webhook, headers: { 'content-type': 'application/json', 'x-hub-signature-256': `sha256=${signature}` } })).ok()).toBeTruthy();
  const sentChannels = async () => {
    const result = z.object({ messages: z.array(z.object({ accountId: z.string(), direction: z.string(), status: z.string(), channel: z.string() })) }).parse(await (await request.get('/api/bootstrap')).json());
    return result.messages.filter(message => message.accountId === 'example_ig_1' && message.direction === 'out' && message.status === 'accepted').map(message => message.channel).sort();
  };
  await expect.poll(sentChannels).toEqual(['public']);
  await tick(commentAt + 999);
  expect(await sentChannels()).toEqual(['public']);
  await tick(commentAt + 1000);
  await expect.poll(sentChannels).toEqual(['dm', 'public']);
  const stored = database("SELECT id, token, expires_at FROM meta_grants WHERE client_business_id='example_business'");
  const grants = z.array(z.object({ id: z.string(), token: z.string(), expires_at: z.number().nullable() })).parse(JSON.parse(stored));
  expect(grants).toHaveLength(1);
  expect(grants[0]?.token).not.toContain('example_token_success');
  const memberships = database("SELECT id, grant_id FROM accounts WHERE id IN ('example_ig_1','example_ig_2') ORDER BY id");
  expect(z.array(z.object({ id: z.string(), grant_id: z.string() })).parse(JSON.parse(memberships)).map(row => row.grant_id)).toEqual([grants[0]?.id, grants[0]?.id]);
  for (const path of ['/api/bootstrap', '/api/export']) {
    const text = await (await request.get(path)).text();
    expect(text).not.toContain('example_token_success');
    expect(text).not.toContain('e2e-meta-secret');
    expect(text).not.toContain(grants[0]?.token ?? 'missing encrypted token');
  }
  for (const scenario of ['discovery_failure', 'empty_cursor', 'cursor_loop', 'conflicting_duplicate']) {
    expect(await connect(request, scenario)).toBe('failed');
    expect((await accounts(request)).map(account => account.id)).toEqual(['example_ig_1', 'example_ig_2']);
  }
  expect(await connect(request, 'hostile')).toBe('connected');
  expect((await accounts(request)).map(account => account.id)).toEqual(['example_ig_1', 'example_ig_2']);
  expect(await connect(request, 'partial')).toBe('partial');
  expect(await accounts(request)).toMatchObject([{ id: 'example_ig_1', status: 'connected' }, { id: 'example_ig_2', status: 'restricted' }]);
  expect(await connect(request, 'reauth')).toBe('connected');
  expect(await accounts(request)).toMatchObject([{ id: 'example_ig_1', status: 'connected' }, { id: 'example_ig_2', status: 'reconnect' }]);
  expect(await connect(request, 'success')).toBe('connected');
  database("UPDATE meta_grants SET expires_at=1 WHERE client_business_id='example_business'");
  expect((await accounts(request)).map(account => account.status)).toEqual(['reconnect', 'reconnect']);
  expect(await connect(request, 'revoked')).toBe('partial');
  expect((await accounts(request)).map(account => account.status)).toEqual(['reconnect', 'reconnect']);
  expect(await connect(request, 'success')).toBe('connected');
  database("INSERT INTO events(id,account_id,payload,received_at) VALUES('example_busy_event','example_ig_1','{}',1); INSERT INTO outbox(id,event_id,state,available_at) VALUES('example_busy_job','example_busy_event','processing',1)");
  expect((await request.delete('/api/accounts/example_ig_1', { data: { confirmation: 'DELETE' } })).status()).toBe(409);
  expect((await accounts(request)).map(account => account.id)).toEqual(['example_ig_1', 'example_ig_2']);
  database("DELETE FROM outbox WHERE id='example_busy_job'; DELETE FROM events WHERE id='example_busy_event'");
  const deleted = await request.delete('/api/accounts/example_ig_1', { data: { confirmation: 'DELETE' } });
  expect(deleted.ok(), await deleted.text()).toBeTruthy();
  expect(await accounts(request)).toMatchObject([{ id: 'example_ig_2', status: 'connected' }]);
  expect(z.array(z.object({ n: z.number() })).parse(JSON.parse(database('SELECT COUNT(*) AS n FROM meta_grants')))[0]?.n).toBe(1);
  expect((await request.delete('/api/accounts/example_ig_2', { data: { confirmation: 'DELETE' } })).ok()).toBeTruthy();
  expect(z.array(z.object({ n: z.number() })).parse(JSON.parse(database('SELECT COUNT(*) AS n FROM meta_grants')))[0]?.n).toBe(0);
});

test('live follow lookup validates Meta booleans, repeats for nonfollowers and recovers fail-closed', async ({ request }) => {
  await login(request);
  expect(await connect(request, 'follow_false')).toBe('connected');
  const input = defaultCampaign('example_ig_1');
  input.publicReply = false;
  input.matching = { mode: 'phrase', include: ['VERIFYFOLLOW'], exclude: [] };
  input.flow = { entry: 'opening', nodes: [
    { id: 'opening', kind: 'message', text: 'Start verification', buttons: [{ kind: 'reply', label: 'Continue', next: 'follow' }], next: null },
    { id: 'follow', kind: 'follow', text: 'Follow before the link.', buttonLabel: 'I followed', next: 'resource' },
    { id: 'resource', kind: 'message', text: 'Verified live resource', buttons: [], next: 'done' },
    { id: 'done', kind: 'end', outcome: 'complete' },
  ] };
  const saved = await request.post('/api/campaigns', { data: input });
  expect(saved.ok()).toBeTruthy();
  const campaignId = z.object({ id: z.string() }).parse(await saved.json()).id;
  expect((await request.post(`/api/campaigns/${campaignId}/publish`)).ok()).toBeTruthy();
  async function webhook(entry: unknown) {
    database("UPDATE accounts SET next_send_at=0 WHERE id='example_ig_1'");
    const raw = JSON.stringify({ object: 'instagram', entry: [entry] });
    expect((await request.post('/webhooks/instagram', { data: raw, headers: { 'content-type': 'application/json', 'x-hub-signature-256': `sha256=${createHmac('sha256', 'e2e-meta-secret').update(raw).digest('hex')}` } })).ok()).toBeTruthy();
    expect((await request.post('/api/demo/tick', { data: {} })).ok()).toBeTruthy();
  }
  let event = 0;
  async function respond(senderId: string, payload: string) {
    await webhook({ id: 'example_ig_1', messaging: [{ sender: { id: senderId }, recipient: { id: 'example_ig_1' }, timestamp: Date.now(), postback: { mid: `example_follow_event_${event++}`, payload, title: 'Continue' } }] });
  }
  const journeySchema = z.array(z.object({ id: z.string(), state: z.string(), node_id: z.string(), wake_at: z.number().nullable() }));
  const journey = (senderId: string) => journeySchema.parse(JSON.parse(database(`SELECT runs.id,runs.state,runs.node_id,runs.wake_at FROM runs JOIN contacts ON contacts.id=runs.contact_id WHERE contacts.instagram_id='${senderId}'`) || '[]'))[0];
  const payload = (runId: string, nodeId: string) => z.array(z.object({ token: z.string() })).parse(JSON.parse(database(`SELECT token FROM response_tokens WHERE run_id='${runId}' AND node_id='${nodeId}'`)))[0]?.token ?? '';
  for (const [index, scenario] of ['follow_false', 'follow_true', 'follow_missing', 'follow_malformed', 'follow_error'].entries()) {
    database("DELETE FROM settings WHERE key='clock'");
    expect(await connect(request, scenario)).toBe('connected');
    const senderId = `example_follow_sender_${index}`;
    await webhook({ id: 'example_ig_1', changes: [{ field: 'comments', value: { id: `example_follow_comment_${index}`, from: { id: senderId, username: senderId }, media: { id: 'example_media' }, text: 'VERIFYFOLLOW' } }] });
    await expect.poll(() => journey(senderId)?.state).toBe('waiting');
    const runId = journey(senderId)?.id ?? '';
    await respond(senderId, payload(runId, 'opening'));
    if (scenario === 'follow_true') {
      await expect.poll(() => journey(senderId)?.state).toBe('complete');
      continue;
    }
    await expect.poll(() => journey(senderId)?.node_id).toBe('follow');
    if (scenario === 'follow_false') {
      await expect.poll(() => journey(senderId)?.state).toBe('waiting');
      await respond(senderId, payload(runId, 'follow'));
      await expect.poll(() => JSON.parse(database(`SELECT COUNT(*) AS n FROM messages WHERE run_id='${runId}' AND direction='out' AND text='Follow before the link.'`))[0]?.n).toBe(2);
      await expect.poll(() => journey(senderId)?.state).toBe('waiting');
    } else {
      await expect.poll(() => journey(senderId)?.wake_at ?? 0).toBeGreaterThan(Date.now());
    }
    expect(JSON.parse(database(`SELECT COUNT(*) AS n FROM messages WHERE run_id='${runId}' AND text='Verified live resource'`))[0]?.n).toBe(0);
    expect(await connect(request, 'follow_true')).toBe('connected');
    if (scenario === 'follow_false') await respond(senderId, payload(runId, 'follow'));
    else expect((await request.post('/api/demo/tick', { data: { now: Date.now() + 61000 } })).ok()).toBeTruthy();
    await expect.poll(() => journey(senderId)?.state).toBe('complete');
    expect(JSON.parse(database(`SELECT COUNT(*) AS n FROM messages WHERE run_id='${runId}' AND text='Verified live resource'`))[0]?.n).toBe(1);
    if (scenario === 'follow_false') await respond(senderId, payload(runId, 'follow'));
    expect(JSON.parse(database(`SELECT COUNT(*) AS n FROM messages WHERE run_id='${runId}' AND text='Verified live resource'`))[0]?.n).toBe(1);
  }
});

test('an Instagram button delivers one resource while an unrelated queued send is blocked', async ({ request }) => {
  await login(request);
  expect(await connect(request, 'success')).toBe('connected');
  expect((await request.post('/api/demo/seed')).ok()).toBeTruthy();
  const suffix = randomUUID().slice(0, 8);
  const keyword = `delivery${suffix}`;
  const senderId = `example_reader_${suffix}`;
  const accountId = 'example_ig_2';
  const blockerAccountId = 'demo-notes';
  expect((await request.post('/api/demo/pacing', { data: { accountId: blockerAccountId, milliseconds: 0 } })).ok()).toBeTruthy();
  const publish = async (accountId: string) => {
    const input = defaultCampaign(accountId);
    input.publicReply = false;
    input.matching.include = [keyword];
    const response = await request.post('/api/campaigns', { data: input });
    expect(response.status(), await response.text()).toBe(201);
    const { id } = z.object({ id: z.string() }).parse(await response.json());
    expect((await request.post(`/api/campaigns/${id}/publish`)).ok()).toBeTruthy();
    return id;
  };
  const campaignId = await publish(accountId);
  const blockerCampaignId = await publish(blockerAccountId);
  const snapshot = z.object({
    runs: z.array(z.object({ id: z.string(), campaignId: z.string(), state: z.string() })),
    messages: z.array(z.object({ runId: z.string().nullable(), direction: z.string(), status: z.string(), text: z.string(), createdAt: z.number() })),
    actions: z.array(z.object({ runId: z.string(), status: z.string(), attempts: z.number() })),
  });
  const state = async () => {
    const response = await request.get('/api/bootstrap');
    expect(response.ok(), await response.text()).toBeTruthy();
    return snapshot.parse(await response.json());
  };
  const comment = (id: string, from: string, media: string) => deliverWebhook(request, {
    id, changes: [{ field: 'comments', value: { id: `example_comment_${suffix}`, from: { id: from }, media: { id: media }, text: keyword } }],
  });
  await comment(accountId, senderId, 'example_media');
  await expect.poll(async () => (await state()).runs.find(run => run.campaignId === campaignId)?.state).toBe('waiting');
  const current = await state();
  const run = current.runs.find(run => run.campaignId === campaignId);
  if (!run) throw new Error('The opening DM did not create a conversation.');
  const opening = current.messages.find(message => message.runId === run.id && message.direction === 'out' && message.status === 'accepted');
  if (!opening) throw new Error('The opening DM was not accepted.');
  await expect.poll(Date.now).toBeGreaterThanOrEqual(opening.createdAt + 1000);
  const payload = z.array(z.object({ token: z.string() })).parse(JSON.parse(database(`SELECT token FROM response_tokens WHERE run_id='${run.id}' AND node_id='opening'`)))[0]?.token;
  if (!payload) throw new Error('The opening DM did not create a response button.');

  const barrier = { accountId: blockerAccountId, nodeId: 'opening' };
  const barrierState = async () => {
    const response = await request.get('/api/demo/send-barrier', { params: barrier });
    expect(response.ok(), await response.text()).toBeTruthy();
    return z.object({ state: z.string() }).parse(await response.json()).state;
  };
  const resourceMessages = async () => (await state()).messages.filter(message =>
    message.runId === run.id && message.direction === 'out' && message.text === 'Here is your guide. Enjoy!');
  expect((await request.post('/api/demo/send-barrier', { data: { ...barrier, mode: 'arm' } })).ok()).toBeTruthy();
  try {
    await comment(blockerAccountId, 'demo-user:queued-reader', 'demo-reel-notes');
    await expect.poll(barrierState).toBe('blocked');
    const postback = { id: accountId, messaging: [{ sender: { id: senderId }, recipient: { id: accountId }, timestamp: Date.now(), postback: { mid: `example_response_${suffix}`, payload, title: 'Send me the guide' } }] };
    await Promise.all([deliverWebhook(request, postback), deliverWebhook(request, postback)]);
    await expect.poll(async () => (await resourceMessages()).map(message => message.status), { timeout: 4000 }).toEqual(['accepted']);
    expect(await barrierState()).toBe('blocked');
  } finally {
    expect((await request.post('/api/demo/send-barrier', { data: { ...barrier, mode: 'release' } })).ok()).toBeTruthy();
  }
  await expect.poll(async () => (await state()).runs.find(run => run.campaignId === blockerCampaignId)?.state).toBe('waiting');
  await expect.poll(async () => (await state()).runs.find(item => item.id === run.id)?.state).toBe('complete');
  expect((await state()).actions.filter(action => action.runId === run.id).map(action => [action.status, action.attempts]))
    .toEqual([['succeeded', 1], ['succeeded', 1]]);
  expect(await resourceMessages()).toHaveLength(1);
});

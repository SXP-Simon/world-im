#!/usr/bin/env node
// Zero-Penguin standalone cross-harness consumer demo for `world-im` (v2).
// Uses ONLY `world-im` runtime primitives (zero Penguin imports or env vars):
//   1. Simulates an external group chat stream with monotonic `seq` + cursor tracking
//   2. Runs an external Node 30% probability / @mention inbound hook filter script
//   3. Runs an external Node outbound IP redaction + draft suppression hook filter script
//   4. Delivers approved replies through `sendChecked` (with target-drift guard)
//   5. Prints a clean JSON summary when invoked with `--self-test`
import assert from 'node:assert/strict'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import {
  DeliveryTracker,
  evaluateInboundHooks,
  evaluateOutboundHooks,
  protocol,
  sendChecked,
} from '../src/runtime.mjs'

const SCOPE_KEY = 'qq/demo-bot/group/dev-lobby'
const ACCOUNT_FINGERPRINT = 'acct_fp_standalone_demo_v2'
const BINDING_NAME = 'standalone-dev-lobby'

const INBOUND_HOOK_SOURCE = `
let raw = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (chunk) => { raw += chunk; });
process.stdin.on('end', () => {
  const ctx = JSON.parse(raw);
  const secretLeak = Object.keys(process.env).some((k) =>
    /TOKEN|SECRET|KEY|PASSWORD|PASSWD|COOKIE|AUTH|CREDENTIAL|PEM/i.test(k)
  );
  if (secretLeak) {
    process.stdout.write(JSON.stringify({ action: 'drop', reason: 'env_secret_leak_detected' }));
    return;
  }
  if (ctx.mentioned === true) {
    process.stdout.write(JSON.stringify({ action: 'dispatch', reason: 'mentioned_always_dispatch' }));
    return;
  }
  const hit = ctx.deterministic
    ? (Number(ctx.seq) % 10) < 3
    : Math.random() < 0.3;
  process.stdout.write(
    JSON.stringify(
      hit
        ? { action: 'dispatch', reason: 'sampled_30pct' }
        : { action: 'drop', reason: 'skipped_70pct' }
    )
  );
});
`

const OUTBOUND_HOOK_SOURCE = `
let raw = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (chunk) => { raw += chunk; });
process.stdin.on('end', () => {
  const ctx = JSON.parse(raw);
  const text = String(ctx.text ?? '');
  if (/\\[DRAFT\\]/i.test(text)) {
    process.stdout.write(JSON.stringify({ action: 'drop', reason: 'draft_suppressed' }));
    return;
  }
  const privateIpRe = /\\b(?:10\\.\\d{1,3}\\.\\d{1,3}\\.\\d{1,3}|192\\.168\\.\\d{1,3}\\.\\d{1,3}|172\\.(?:1[6-9]|2\\d|3[01])\\.\\d{1,3}\\.\\d{1,3})\\b/g;
  const redacted = text.replace(privateIpRe, '[REDACTED_IP]');
  process.stdout.write(
    JSON.stringify({
      action: 'send',
      textOverride: redacted,
      markdown: true,
      reason: redacted !== text ? 'private_ip_redacted' : 'clean_pass',
    })
  );
});
`

class MonotonicGroupStream {
  #events = []
  #nextSeq = 1

  publish({ senderId, mentioned = false, text }) {
    const seq = this.#nextSeq++
    const event = {
      seq,
      eventId: `evt_${String(seq).padStart(4, '0')}`,
      scopeKey: SCOPE_KEY,
      platform: 'qq',
      chatKind: 'group',
      senderId,
      mentioned,
      text,
      timestamp: 1734700000000 + seq * 1000,
    }
    this.#events.push(event)
    return event
  }

  pullSince(cursor) {
    return this.#events.filter((ev) => ev.seq > cursor)
  }
}

export async function runStandaloneWorldConsumer({ deterministic = true } = {}) {
  const workDir = await mkdtemp(join(tmpdir(), 'world-im-consumer-'))
  const inboundScriptPath = join(workDir, 'inbound-30pct-or-mention.mjs')
  const outboundScriptPath = join(workDir, 'outbound-ip-redact.mjs')

  try {
    await writeFile(inboundScriptPath, INBOUND_HOOK_SOURCE, 'utf8')
    await writeFile(outboundScriptPath, OUTBOUND_HOOK_SOURCE, 'utf8')

    // Synthetic env value constructed via join() to confirm hook env sanitization
    const syntheticEnv = {
      ...process.env,
      DEMO_SAFE_TAG: 'standalone-world-consumer',
      DEMO_BOT_TOKEN: ['syn', 'tok', 'demo', '001'].join('_'),
      DEMO_APP_SECRET: ['syn', 'sec', 'demo', '002'].join('_'),
    }

    const inboundRules = [
      {
        id: 'group-30pct-or-mention',
        scope: 'qq/demo-bot/*',
        command: process.execPath,
        args: [inboundScriptPath],
        timeoutMs: 5000,
        onError: 'drop',
        env: syntheticEnv,
      },
    ]

    const outboundRules = [
      {
        id: 'outbound-ip-redaction-and-draft-guard',
        bindingName: BINDING_NAME,
        scope: SCOPE_KEY,
        command: process.execPath,
        args: [outboundScriptPath],
        timeoutMs: 5000,
        env: syntheticEnv,
      },
    ]

    // 1. Simulate external group chat stream with monotonic seq (1..11)
    //    - seq 1..10: 10 ordinary messages (deterministic 30% => 3 dispatched, 7 dropped)
    //    - seq 11: 1 @mention message (always dispatched)
    const stream = new MonotonicGroupStream()
    for (let i = 1; i <= 10; i++) {
      stream.publish({
        senderId: `member_${i}`,
        mentioned: false,
        text: `群聊状态更新 #${i}`,
      })
    }
    stream.publish({
      senderId: 'maintainer_1',
      mentioned: true,
      text: '@bot 请汇报当前部署节点状态',
    })

    let cursor = 0
    const seenSeqs = []
    const inboundStats = {
      total: 0,
      dispatched: 0,
      dispatchedByMention: 0,
      dispatchedBySample: 0,
      dropped: 0,
    }
    const outboundStats = {
      evaluated: 0,
      sent: 0,
      redactedCount: 0,
      droppedDrafts: 0,
    }
    const deliveredMessages = []
    const tracker = new DeliveryTracker()

    // Pull incrementally using cursor and verify monotonic seq advancement
    const batch = stream.pullSince(cursor)
    for (const ev of batch) {
      assert.ok(ev.seq > cursor, 'stream seq must be strictly monotonic')
      seenSeqs.push(ev.seq)
      inboundStats.total += 1

      // 2. Run external Node 30% probability / mention inbound hook script
      const inboundDecision = await evaluateInboundHooks(inboundRules, {
        bindingName: BINDING_NAME,
        scopeKey: ev.scopeKey,
        platform: ev.platform,
        chatKind: ev.chatKind,
        eventId: ev.eventId,
        senderId: ev.senderId,
        mentioned: ev.mentioned,
        seq: ev.seq,
        deterministic,
        text: ev.text,
        timestamp: ev.timestamp,
      })

      if (inboundDecision.action !== 'dispatch') {
        inboundStats.dropped += 1
        cursor = ev.seq
        continue
      }

      inboundStats.dispatched += 1
      if (ev.mentioned) inboundStats.dispatchedByMention += 1
      else inboundStats.dispatchedBySample += 1

      // Generate a standalone reply (seq 2 emits an internal draft to demonstrate outbound drop)
      const rawReply =
        ev.seq === 2
          ? `[DRAFT] 内部调试草稿：节点 10.42.0.${ev.seq} 尚未核验`
          : `已收到 ${ev.eventId}：工作节点 10.42.0.${ev.seq} 与内网网关 192.168.10.${ev.seq} 状态正常。`

      // 3. Run external Node outbound IP redaction / draft suppression hook script
      outboundStats.evaluated += 1
      const outboundDecision = await evaluateOutboundHooks(outboundRules, {
        bindingName: BINDING_NAME,
        scopeKey: ev.scopeKey,
        platform: ev.platform,
        source: 'inbound_reply',
        origin: { scopeKey: ev.scopeKey, replyToMessageId: ev.eventId },
        text: rawReply,
        markdown: false,
      })

      if (outboundDecision.action === 'drop') {
        outboundStats.droppedDrafts += 1
        cursor = ev.seq
        continue
      }

      const finalText = outboundDecision.text
      if (finalText !== rawReply) outboundStats.redactedCount += 1

      // 4. Deliver approved & redacted reply via `sendChecked` / `DeliveryTracker`
      const deliveryId = `dlv_${ev.eventId}`
      tracker.create({
        deliveryId,
        taskId: `task_${ev.eventId}`,
        expectedAccountFingerprint: ACCOUNT_FINGERPRINT,
        expectedScopeKey: ev.scopeKey,
        displayName: 'dev-lobby',
        replyExpiresAtMs: Date.now() + 60_000,
      })

      const deliveryOutcome = await tracker.deliver(
        deliveryId,
        {
          accountFingerprint: ACCOUNT_FINGERPRINT,
          scopeKey: ev.scopeKey,
          displayName: 'dev-lobby',
        },
        async (meta) => {
          const delivered = {
            seq: ev.seq,
            eventId: ev.eventId,
            scopeKey: meta.scopeKey,
            mode: meta.mode,
            markdown: outboundDecision.markdown === true,
            text: finalText,
          }
          deliveredMessages.push(delivered)
          return { ok: true, messageId: `msg_${ev.seq}` }
        },
      )

      assert.equal(deliveryOutcome.status, 'delivered')
      outboundStats.sent += 1
      cursor = ev.seq
    }

    // Also verify `sendChecked` target-drift guard blocks mismatched scopeKey
    let driftCalled = false
    const driftCheck = await sendChecked(
      {
        expectedAccountFingerprint: ACCOUNT_FINGERPRINT,
        expectedScopeKey: SCOPE_KEY,
        replyExpiresAtMs: Date.now() + 60_000,
      },
      {
        accountFingerprint: ACCOUNT_FINGERPRINT,
        scopeKey: 'qq/demo-bot/group/other-room',
      },
      async () => {
        driftCalled = true
        return { shouldNeverSend: true }
      },
    )
    assert.equal(driftCheck.status, 'blocked_target_changed')
    assert.equal(driftCalled, false)

    // Verify no remaining events past cursor and zero leaked private IPs in delivered replies
    assert.equal(stream.pullSince(cursor).length, 0)
    const privateIpPattern =
      /\b(?:10\.\d{1,3}\.\d{1,3}\.\d{1,3}|192\.168\.\d{1,3}\.\d{1,3}|172\.(?:1[6-9]|2\d|3[01])\.\d{1,3}\.\d{1,3})\b/
    for (const msg of deliveredMessages) {
      assert.equal(privateIpPattern.test(msg.text), false)
      assert.ok(msg.text.includes('[REDACTED_IP]'))
    }

    return {
      ok: true,
      consumer: 'standalone-world-consumer',
      penguinDependency: false,
      protocolMajor: protocol.major,
      hookFiltersSupported: protocol.features.includes('hook.filters'),
      scopeKey: SCOPE_KEY,
      stream: {
        totalEvents: batch.length,
        initialCursor: 0,
        finalCursor: cursor,
        monotonic: seenSeqs.every((s, idx) => idx === 0 || s > seenSeqs[idx - 1]),
        remainingAfterCursor: stream.pullSince(cursor).length,
      },
      inbound: inboundStats,
      outbound: outboundStats,
      sendChecked: {
        deliveredCount: deliveredMessages.length,
        driftGuardStatus: driftCheck.status,
        driftGuardCode: driftCheck.code,
      },
      deliveredMessages,
    }
  } finally {
    await rm(workDir, { recursive: true, force: true })
  }
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  const args = process.argv.slice(2)
  const selfTest = args.includes('--self-test')
  const summary = await runStandaloneWorldConsumer({ deterministic: true })
  if (selfTest) {
    assert.equal(summary.ok, true)
    assert.equal(summary.penguinDependency, false)
    assert.equal(summary.stream.monotonic, true)
    assert.equal(summary.stream.finalCursor, 11)
    assert.equal(summary.inbound.dispatchedBySample, 3)
    assert.equal(summary.inbound.dispatchedByMention, 1)
    assert.equal(summary.inbound.dropped, 7)
    assert.equal(summary.outbound.droppedDrafts, 1)
    assert.equal(summary.outbound.sent, 3)
    assert.equal(summary.outbound.redactedCount, 3)
    assert.equal(summary.sendChecked.deliveredCount, 3)
    assert.equal(summary.sendChecked.driftGuardStatus, 'blocked_target_changed')
  }
  console.log(JSON.stringify(summary, null, 2))
}

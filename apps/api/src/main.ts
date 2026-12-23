import cookie from '@fastify/cookie';
import multipart from '@fastify/multipart';
import Fastify, { type FastifyBaseLogger, type FastifyError } from 'fastify';
import { ZodError } from 'zod';
import { createRedis } from '@omni/server';
import { PUBSUB, WS } from '@omni/shared';
import { registerAuth } from './auth.ts';
import { db, log, redis } from './context.ts';
import { emitToWorkspace, setupRealtime } from './realtime.ts';
import { authRoutes } from './routes/auth.ts';
import { channelRoutes } from './routes/channels.ts';
import { conversationRoutes } from './routes/conversations.ts';
import { crmRoutes } from './routes/crm.ts';
import { devRoutes } from './routes/dev.ts';
import { fileRoutes } from './routes/files.ts';
import { userRoutes } from './routes/users.ts';
import { orgRoutes } from './routes/org.ts';
import { webhookRoutes } from './routes/webhooks.ts';
import { regionRoutes } from './routes/regions.ts';
import { contactRoutes } from './routes/contacts.ts';
import { contactReviewRoutes } from './routes/contact-review.ts';
import { contactSyncRoutes } from './routes/contact-sync.ts';
import { taskProductRoutes } from './routes/tasks-products.ts';
import { aiRoutes } from './routes/ai.ts';
import { quickstartRoutes } from './routes/quickstart.ts';
import { aiFeedbackRoutes } from './routes/ai-feedback.ts';
import { growthRoutes } from './routes/growth.ts';
import { adsRoutes } from './routes/ads.ts';
import { aiToolRoutes } from './routes/ai-tools.ts';
import { erpPanelRoutes } from './routes/erp-panel.ts';
import { commerceHookRoutes, commerceRoutes, pollPendingPayments } from './routes/commerce.ts';
import { livechatAdminRoutes, livechatRoutes } from './routes/livechat.ts';
import { ticketRoutes } from './routes/tickets.ts';
import { aiAgentRoutes } from './routes/ai-agents.ts';
import { trackerAdminRoutes, trackerPublicRoutes } from './routes/tracker.ts';
import { automationRoutes } from './routes/automation.ts';
import { startConversationRoutes } from './routes/start-conversation.ts';
import { campaignRoutes } from './routes/campaigns.ts';
import { integrationRoutes, widgetRoutes } from './routes/integrations.ts';
import { publicApiRoutes } from './routes/public-api.ts';
import { syncModeratedGroups } from './services/groups.ts';
import { startWebhookWorker } from './services/webhooks.ts';
import { startWebhookOutbox } from './services/webhooks-v1.ts';
import { apiDocsRoutes, publicApiV1Routes } from './routes/public-api-v1.ts';
import { styleRoutes } from './routes/style.ts';
import { relayPresence, whatsappRoutes } from './routes/whatsapp.ts';
import { spamRoutes } from './routes/spam.ts';
import { waBusinessRoutes } from './routes/wa-business.ts';
import { startLabelSync } from './services/wa-business.ts';
import { callRoutes } from './routes/calls.ts';
import { profanityRoutes } from './routes/profanity.ts';
import { crmPlusRoutes, extractionRoutes } from './routes/crm-plus.ts';
import { startExtractionWorker } from './services/extraction.ts';
import { startCopilotDebouncer } from './services/copilot-debounce.ts';
import { lifecycleRoutes } from './routes/lifecycle.ts';
import { analyticsRoutes } from './routes/analytics.ts';
import { governanceRoutes, startTrashRetention } from './routes/governance.ts';
import { collabRoutes } from './routes/collab.ts';
import { waSessionRoutes } from './routes/wa-session.ts';
import { autoHookRoutes, autoRoutes } from './routes/auto.ts';
import { startAutoEngine } from './services/auto-engine.ts';
import { startAutoTriggerSync } from './services/auto-meta.ts';
import { startOrchestration } from './services/orchestration.ts';
import { startLifecycle } from './services/lifecycle.ts';
import { syncListsToRedis } from './services/gatekeeper.ts';
import { startThreatFeeds } from './services/threat-feeds.ts';
import { startStyleLearning } from './services/style.ts';
import { opsRoutes, securityHeaders, startRetention } from './services/ops.ts';
import { expireSessions, startAutomationWorker } from './services/automation.ts';
import { startCampaignScheduler } from './services/campaigns.ts';
import { configureAi } from '@omni/ai';
import { getChannel, startIngestWorker } from './services/ingest.ts';
import { eq } from 'drizzle-orm';
import { users } from '@omni/db';
import { notificationRoutes } from './routes/notifications.ts';
import { smartRoutes } from './routes/smart.ts';
import { smartAiRoutes } from './routes/smart-ai.ts';
import { startSmartCrm } from './services/smart-task.ts';
import { calendarRoutes } from './routes/calendar.ts';
import { calendarSyncRoutes } from './routes/calendar-sync.ts';
import { bookingPublicRoutes } from './routes/booking-public.ts';
import { calendarAiRoutes } from './routes/calendar-ai.ts';
import { settingsRoutes } from './routes/settings.ts';
import { featureHealthRoutes } from './routes/feature-health.ts';
import { installAutoAudit } from './services/audit.ts';
import { installRouteMonitor } from './services/feature-health.ts';
import { startHealthWatch } from './services/health-remediation.ts';
import { syncPermissionCatalog } from './services/permission-review.ts';
import { startCalendarSync } from './services/calendar-sync.ts';
import { startBookingJobs } from './services/booking-jobs.ts';
import { onTaskDue, startNotifications } from './services/notification-sources.ts';
import { notify } from './services/notifications.ts';

configureAi({
  db,
  redis,
  log,
  notify: (n) => notifyExternal(n),
});

/** Notifikasi dari proses/paket lain (worker, router AI): hanya menyebut user → workspace dicari di sini. */
async function notifyExternal(n: { userId: string; type: string; taskId?: string; title?: string; body?: string; link?: string }) {
  if (n.type === 'task.due' && n.taskId) return onTaskDue(n.taskId);
  const [u] = await db.select({ ws: users.workspaceId }).from(users).where(eq(users.id, n.userId));
  if (!u || !n.title) return;
  await notify({ workspaceId: u.ws, type: n.type === 'ai_source' ? 'ai.source_error' : 'automation', userIds: [n.userId], title: n.title, body: n.body, link: n.link, groupKey: `${n.type}:${n.link ?? n.title}` });
}

const app = Fastify({ loggerInstance: log as FastifyBaseLogger, trustProxy: true, bodyLimit: 2 * 1024 * 1024 });

await app.register(cookie);
await app.register(multipart, { limits: { fileSize: 64 * 1024 * 1024, files: 1 } });
registerAuth(app);
securityHeaders(app);
installRouteMonitor(app);
installAutoAudit(app);

app.setErrorHandler((err: FastifyError, req, reply) => {
  if (err instanceof ZodError) {
    return reply.code(400).send({ error: err.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ') });
  }
  const status = err.statusCode ?? 500;
  if (status >= 500) req.log.error({ err }, 'request gagal');
  // Petunjuk menyebut menu internal: jangan dikirim ke pengunjung tanpa sesi (mis. halaman booking publik)
  const hint = req.user && status < 500 ? (err as { hint?: unknown }).hint : undefined;
  const data = req.user && status < 500 ? (err as { data?: unknown }).data : undefined;
  return reply.code(status).send({ error: status >= 500 ? 'Terjadi kesalahan server' : err.message, ...(hint ? { hint } : {}), ...(data ? { data } : {}) });
});

await app.register(
  async (api) => {
    await api.register(authRoutes);
    await api.register(userRoutes);
    await api.register(regionRoutes);
    await api.register(orgRoutes);
    await api.register(channelRoutes);
    await api.register(conversationRoutes);
    await api.register(crmRoutes);
    await api.register(fileRoutes);
    // Simulator hanya untuk pengembangan (produksi: ENABLE_SIMULATOR=1 bila memang perlu)
    if (process.env.NODE_ENV !== 'production' || process.env.ENABLE_SIMULATOR === '1') await api.register(devRoutes);
    await api.register(webhookRoutes);
    await api.register(contactRoutes);
    await api.register(contactReviewRoutes);
    await api.register(contactSyncRoutes);
    await api.register(taskProductRoutes);
    await api.register(aiRoutes);
    await api.register(quickstartRoutes);
    await api.register(aiFeedbackRoutes);
    await api.register(growthRoutes);
    await api.register(ticketRoutes);
    await api.register(commerceRoutes);
    await api.register(erpPanelRoutes);
    await api.register(adsRoutes);
    await api.register(aiToolRoutes);
    await api.register(livechatAdminRoutes);
    await api.register(aiAgentRoutes);
    await api.register(trackerAdminRoutes);
    await api.register(settingsRoutes);
    await api.register(automationRoutes);
    await api.register(startConversationRoutes);
    await api.register(campaignRoutes);
    await api.register(integrationRoutes);
    await api.register(styleRoutes);
    await api.register(opsRoutes);
    await api.register(whatsappRoutes);
    await api.register(spamRoutes);
    await api.register(profanityRoutes);
    await api.register(callRoutes);
    await api.register(waBusinessRoutes);
    await api.register(crmPlusRoutes);
    await api.register(extractionRoutes);
    await api.register(lifecycleRoutes);
    await api.register(analyticsRoutes);
    await api.register(governanceRoutes);
    await api.register(collabRoutes);
    await api.register(waSessionRoutes);
    await api.register(autoRoutes);
    await api.register(autoHookRoutes);
    await api.register(notificationRoutes);
    await api.register(smartRoutes);
    await api.register(smartAiRoutes);
    await api.register(calendarRoutes);
    await api.register(calendarSyncRoutes);
    await api.register(bookingPublicRoutes);
    await api.register(calendarAiRoutes);
    await api.register(featureHealthRoutes);
    api.get('/health', async () => ({ ok: true }));
  },
  { prefix: '/api' },
);

await app.register(publicApiRoutes, { prefix: '/public/v1' });
await app.register(publicApiV1Routes, { prefix: '/api/v1', root: app });
await app.register(apiDocsRoutes);
await app.register(widgetRoutes);
await app.register(livechatRoutes);
await app.register(commerceHookRoutes);
await app.register(trackerPublicRoutes);

await setupRealtime(app);
startWebhookWorker();
startWebhookOutbox();
startStyleLearning();
startRetention();
startThreatFeeds();
startExtractionWorker();
startCopilotDebouncer();
startLifecycle();
startTrashRetention();
startOrchestration();
await syncListsToRedis().catch((err) => log.error({ err }, 'sinkron daftar spam gagal'));
await syncModeratedGroups().catch((err) => log.error({ err }, 'sinkron grup moderasi gagal'));
startIngestWorker();
startAutomationWorker();
startAutoTriggerSync();
startAutoEngine();
startCampaignScheduler();
startLabelSync();
startNotifications();
void syncPermissionCatalog();
startHealthWatch();
startSmartCrm();
startCalendarSync();
startBookingJobs();
setInterval(() => void pollPendingPayments().catch((err) => log.error({ err }, 'cek pembayaran berkala gagal')), 60_000);
setInterval(() => void expireSessions().catch((err) => log.error({ err }, 'expire sesi alur gagal')), 60_000);

// QR & status live dari gateway WA → teruskan ke browser admin di workspace terkait.
const sub = createRedis();
await sub.subscribe(PUBSUB.waLive, PUBSUB.notify, PUBSUB.waPresence);
sub.on('message', async (channel, raw) => {
  if (channel === PUBSUB.waPresence) {
    void relayPresence(raw).catch((err) => log.warn({ err }, 'relay presence gagal'));
    return;
  }
  if (channel === PUBSUB.notify) {
    void (async () => notifyExternal(JSON.parse(raw)))().catch((err) => log.error({ err }, 'notifikasi tidak valid'));
    return;
  }
  try {
    const data = JSON.parse(raw) as { channelId: string; qr?: string };
    const ch = await getChannel(data.channelId);
    if (ch) emitToWorkspace(ch.workspaceId, WS.channelLive, data);
  } catch (err) {
    log.error({ err }, 'pesan wa:live tidak valid');
  }
});

const port = Number(process.env.API_PORT ?? 3001);
await app.listen({ port, host: process.env.API_HOST ?? '127.0.0.1' });

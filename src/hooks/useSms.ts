// Data for the SMS page. Reads go straight to the tables (row-level security
// decides); sending goes through the database functions and the `sms` Edge
// Function, which is the only thing that talks to Termii.

import { useQuery, useQueryClient } from '@tanstack/react-query';
import { supabase } from '@/integrations/supabase/client';
import type { Audience } from '@/lib/sms';

// The SMS tables are newer than the generated types.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const db = supabase as any;

/** sms: sent through Termii. whatsapp: opened in WhatsApp and sent by hand. */
export type SmsChannel = 'sms' | 'whatsapp';

export interface SmsAccess { view: boolean; send: boolean; configure: boolean }

export interface SmsSettings {
  sender_id: string | null;
  channel: 'generic' | 'dnd';
  reminders_enabled: boolean;
  reminder_hour: number;
}

export interface SmsCampaign {
  id: string; title: string; body: string; kind: 'campaign' | 'reminder'; channel: SmsChannel; audience: Audience | Record<string, unknown>;
  status: 'scheduled' | 'sending' | 'sent' | 'cancelled';
  scheduled_at: string | null; created_at: string; started_at: string | null; finished_at: string | null;
  total: number; queued: number; sent: number; delivered: number; failed: number; skipped: number; pages: number; cost: number;
}

export interface SmsMessage {
  id: string; phone: string; name: string | null; body: string; segments: number;
  status: 'queued' | 'sending' | 'sent' | 'delivered' | 'failed' | 'skipped'; error: string | null;
  sent_at: string | null; delivered_at: string | null;
}

export interface SmsTemplate { id: string; name: string; body: string }
export interface SmsList { id: string; name: string; description: string | null; created_at: string; count: number }
export interface SmsRule { id: string; name: string; trigger: 'before_due' | 'after_due' | 'before_event'; days: number; body: string; is_active: boolean }

export interface AudienceSummary {
  recipients: number; pages: number; longest: number;
  no_phone: number; invalid: number; opted_out: number; no_invoice: number;
  sample: { name: string | null; phone: string; text: string }[];
}

export interface SmsBalance { connected: boolean; balance?: number; currency?: string; error?: string }

/** Call the Edge Function. Its own error message is the one shown. */
export async function callSms<T>(body: Record<string, unknown>): Promise<T> {
  const { data, error } = await supabase.functions.invoke('sms', { body });
  if (error) {
    let message = '';
    try {
      const res = (error as { context?: Response }).context;
      message = ((await res?.json?.()) as { error?: string } | undefined)?.error ?? '';
    } catch { /* no body */ }
    if (!message && /not found|404|failed to send|fetch/i.test(error.message ?? '')) {
      message = 'The SMS service has not been set up yet. Ask an admin to finish the set-up (DEPLOYMENT.md, "SMS").';
    }
    throw new Error(message || 'The SMS service could not be reached. Try again.');
  }
  return data as T;
}

export interface DispatchResult { sent: number; failed: number; remaining: number; stopped: string | null }

/**
 * Send what is queued for a campaign. The function works for under a minute
 * at a time, so a long list takes several calls; anything still left after
 * this is picked up by the timer.
 */
export async function sendQueued(campaignId: string, onProgress?: (done: DispatchResult) => void): Promise<DispatchResult> {
  const total: DispatchResult = { sent: 0, failed: 0, remaining: 0, stopped: null };
  for (let round = 0; round < 40; round++) {
    const r = await callSms<DispatchResult>({ action: 'dispatch', campaign_id: campaignId });
    total.sent += r.sent; total.failed += r.failed; total.remaining = r.remaining; total.stopped = r.stopped;
    onProgress?.({ ...total });
    if (r.stopped || r.remaining === 0 || r.sent + r.failed === 0) break;
  }
  return total;
}

export const smsKeys = {
  access: ['sms', 'access'] as const,
  settings: ['sms', 'settings'] as const,
  balance: ['sms', 'balance'] as const,
  campaigns: ['sms', 'campaigns'] as const,
  templates: ['sms', 'templates'] as const,
  lists: ['sms', 'lists'] as const,
  rules: ['sms', 'rules'] as const,
  optOuts: ['sms', 'opt-outs'] as const,
};

/** What this person may do. An error means the database update has not been applied. */
export function useSmsAccess() {
  return useQuery<SmsAccess>({
    queryKey: smsKeys.access, retry: false,
    queryFn: async () => { const { data, error } = await db.rpc('sms_my_access'); if (error) throw error; return data; },
  });
}

export function useSmsSettings(enabled = true) {
  return useQuery<SmsSettings>({
    queryKey: smsKeys.settings, enabled,
    queryFn: async () => { const { data, error } = await db.from('sms_settings').select('*').eq('id', 1).single(); if (error) throw error; return data; },
  });
}

export function useSmsBalance(enabled = true) {
  return useQuery<SmsBalance>({
    queryKey: smsKeys.balance, enabled, retry: false, staleTime: 60_000,
    queryFn: async () => {
      try { return await callSms<SmsBalance>({ action: 'balance' }); }
      catch (e) { return { connected: false, error: (e as Error).message }; }
    },
  });
}

export function useSmsCampaigns(enabled = true) {
  return useQuery<SmsCampaign[]>({
    queryKey: smsKeys.campaigns, enabled,
    queryFn: async () => {
      const { data, error } = await db.from('sms_campaign_stats').select('*').order('created_at', { ascending: false }).limit(300);
      if (error) throw error;
      return data ?? [];
    },
    // While something is going out, keep the counts moving.
    refetchInterval: (q) => ((q.state.data ?? []).some((c) => c.status === 'sending') ? 4000 : false),
  });
}

export function useSmsTemplates(enabled = true) {
  return useQuery<SmsTemplate[]>({
    queryKey: smsKeys.templates, enabled,
    queryFn: async () => { const { data, error } = await db.from('sms_templates').select('id, name, body').order('name'); if (error) throw error; return data ?? []; },
  });
}

export function useSmsLists(enabled = true) {
  return useQuery<SmsList[]>({
    queryKey: smsKeys.lists, enabled,
    queryFn: async () => {
      const { data, error } = await db.from('sms_lists').select('id, name, description, created_at, sms_contacts(count)').order('name');
      if (error) throw error;
      return (data ?? []).map((l: SmsList & { sms_contacts?: { count: number }[] }) => ({ ...l, count: l.sms_contacts?.[0]?.count ?? 0 }));
    },
  });
}

export function useSmsRules(enabled = true) {
  return useQuery<SmsRule[]>({
    queryKey: smsKeys.rules, enabled,
    queryFn: async () => { const { data, error } = await db.from('sms_reminder_rules').select('*').order('created_at'); if (error) throw error; return data ?? []; },
  });
}

export async function audienceSummary(audience: Audience, body: string | null): Promise<AudienceSummary> {
  const { data, error } = await db.rpc('sms_audience_summary', { p_audience: audience, p_body: body });
  if (error) throw error;
  return data;
}

export function useRefreshSms() {
  const qc = useQueryClient();
  return () => qc.invalidateQueries({ queryKey: ['sms'] });
}

export { db as smsDb };

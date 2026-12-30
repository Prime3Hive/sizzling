// SMS to customers: write a message, choose who gets it from the portal's own
// customers and invoices or from an imported list, send now or later, and let
// reminders send themselves.

import { useEffect, useMemo, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { ArrowLeft, CircleAlert, Send, Settings2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { PageHeader, StatTile } from "@/components/shell/ui";
import { PhoneSummary } from "@/components/shell/phone";
import { formatNairaCompact } from "@/lib/currency";
import { formatDateTime, monthStart, todayLagos, lagosDate } from "@/lib/dates";
import { plural } from "@/lib/utils";
import { useNewParam } from "@/hooks/useNewParam";
import {
  useRefreshSms, useSmsAccess, useSmsBalance, useSmsCampaigns, useSmsLists, useSmsRules, useSmsSettings, useSmsTemplates,
} from "@/hooks/useSms";
import { SmsComposer, type ComposerPreset } from "@/components/sms/SmsComposer";
import { SmsHistory } from "@/components/sms/SmsHistory";
import { SmsContacts } from "@/components/sms/SmsContacts";
import { SmsReminders } from "@/components/sms/SmsReminders";
import { SmsTemplates } from "@/components/sms/SmsTemplates";
import { SmsSettingsDialog } from "@/components/sms/SmsSettings";

const NOT_READY = "SMS needs the database update of 29 Dec 2026 (sms). Ask an admin to apply it.";
const TABS = ["messages", "contacts", "reminders", "templates"] as const;
type Tab = (typeof TABS)[number];

export default function Sms() {
  const [params, setParams] = useSearchParams();
  const tab = (TABS as readonly string[]).includes(params.get("tab") ?? "") ? (params.get("tab") as Tab) : "messages";
  const setTab = (t: string) => setParams((p) => { const n = new URLSearchParams(p); if (t === "messages") n.delete("tab"); else n.set("tab", t); return n; }, { replace: true });

  const access = useSmsAccess();
  const ok = access.data?.view === true;
  const settings = useSmsSettings(ok);
  const balance = useSmsBalance(ok);
  const campaigns = useSmsCampaigns(ok);
  const templates = useSmsTemplates(ok);
  const lists = useSmsLists(ok);
  const rules = useSmsRules(ok);
  const refresh = useRefreshSms();

  const [composer, setComposer] = useState<{ preset: ComposerPreset | null } | null>(null);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [openCampaign, setOpenCampaign] = useState<string | null>(null);
  const compose = (preset?: ComposerPreset) => setComposer({ preset: preset ?? null });

  // Opened from the phone's ＋ New sheet: straight into a new message.
  const wantsNew = useNewParam();
  const maySend = access.data?.send === true;
  useEffect(() => {
    if (wantsNew && maySend) setComposer({ preset: null });
  }, [wantsNew, maySend]);

  const figures = useMemo(() => {
    const from = monthStart(todayLagos());
    // WhatsApp messages are sent by hand and cost nothing: they stay out of the SMS figures.
    const month = (campaigns.data ?? []).filter((c) => c.channel !== 'whatsapp' && lagosDate(new Date(c.started_at ?? c.created_at)) >= from);
    const sent = month.reduce((n, c) => n + c.sent, 0);
    const delivered = month.reduce((n, c) => n + c.delivered, 0);
    const failed = month.reduce((n, c) => n + c.failed, 0);
    const scheduled = (campaigns.data ?? []).filter((c) => c.status === "scheduled")
      .sort((a, b) => (a.scheduled_at ?? "").localeCompare(b.scheduled_at ?? ""));
    return { sent, delivered, failed, scheduled };
  }, [campaigns.data]);

  if (access.isLoading) return <Skeleton className="h-72 w-full" />;
  if (access.error) {
    return (
      <div className="space-y-6">
        <PageHeader title="SMS" description="Text messages to your customers." />
        <Card><CardContent className="pt-6 text-sm text-muted-foreground">{NOT_READY}</CardContent></Card>
      </div>
    );
  }
  const can = access.data!;
  const connected = balance.data?.connected === true;
  const loadingFigures = campaigns.isLoading;
  const activeRules = (rules.data ?? []).filter((r) => r.is_active).length;

  const tiles = (
    <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
      <StatTile label="Termii balance" loading={balance.isLoading}
        value={connected ? formatNairaCompact(balance.data!.balance ?? 0) : "Not connected"}
        sub={connected ? "Each page of each text is paid from this" : "Nothing can be sent yet"} />
      <StatTile label="SMS sent this month" loading={loadingFigures} value={figures.sent}
        sub={figures.failed > 0 ? `${figures.failed} failed` : "texts handed to the networks"} />
      <StatTile label="Delivered" loading={loadingFigures}
        value={figures.sent > 0 ? `${Math.round((figures.delivered / figures.sent) * 100)}%` : "—"}
        sub={figures.sent > 0 ? `${figures.delivered} of ${figures.sent} confirmed on the phone` : "of this month's texts"} />
      <StatTile label="Coming up" loading={loadingFigures || rules.isLoading}
        value={figures.scheduled.length}
        sub={figures.scheduled[0]?.scheduled_at
          ? `Next ${formatDateTime(figures.scheduled[0].scheduled_at)}`
          : settings.data?.reminders_enabled ? `${plural(activeRules, "reminder")} running` : "Nothing scheduled"} />
    </div>
  );

  return (
    <div className="space-y-6 max-md:space-y-4">
      <PageHeader
        eyebrow={(
          // On a phone the top bar names the tab (Customers), so the page names itself here.
          <span className="inline-flex items-center gap-2">
            <Link to="/business/customers" className="inline-flex items-center gap-1.5 hover:text-foreground"><ArrowLeft className="h-3.5 w-3.5" aria-hidden />Customers</Link>
            <span className="font-bold text-foreground lg:hidden" aria-hidden>/ SMS</span>
          </span>
        )}
        title="SMS"
        description="Message your customers by SMS, or by WhatsApp sent by hand."
        actions={(
          <>
            {can.configure && (
              <Button variant="outline" onClick={() => setSettingsOpen(true)}><Settings2 className="mr-2 h-4 w-4" aria-hidden />Settings</Button>
            )}
            {can.send && <Button onClick={() => compose()}><Send className="mr-2 h-4 w-4" aria-hidden />New message</Button>}
          </>
        )}
      />

      {!balance.isLoading && !connected && (
        <div className="flex gap-3 rounded-2xl border border-dashed p-4 text-sm">
          <CircleAlert className="mt-0.5 h-5 w-5 shrink-0 text-amber-600" aria-hidden />
          <div className="min-w-0">
            <p className="font-semibold">SMS is not connected to Termii yet</p>
            <p className="text-muted-foreground">
              {balance.data?.error ?? "The Termii API key has not been given to the portal."}{" "}
              You can still set up lists, templates and reminders; nothing is sent until it is connected.
              {can.configure && " The steps are in DEPLOYMENT.md under \"SMS\"."}
            </p>
          </div>
        </div>
      )}

      <PhoneSummary figures={[
        { label: "Balance", value: connected ? formatNairaCompact(balance.data!.balance ?? 0) : "—" },
        { label: "Sent this month", value: figures.sent },
      ]}>{tiles}</PhoneSummary>

      <Tabs value={tab} onValueChange={setTab}>
        <TabsList>
          <TabsTrigger value="messages">Messages</TabsTrigger>
          <TabsTrigger value="contacts">Contacts</TabsTrigger>
          <TabsTrigger value="reminders">Reminders</TabsTrigger>
          <TabsTrigger value="templates">Templates</TabsTrigger>
        </TabsList>
        <TabsContent value="messages" className="mt-4">
          <SmsHistory campaigns={campaigns.data ?? []} loading={campaigns.isLoading} access={can}
            openId={openCampaign} onOpen={setOpenCampaign} onCompose={compose} />
        </TabsContent>
        <TabsContent value="contacts" className="mt-4">
          <SmsContacts lists={lists.data ?? []} loading={lists.isLoading} access={can} onCompose={compose} />
        </TabsContent>
        <TabsContent value="reminders" className="mt-4">
          <SmsReminders rules={rules.data ?? []} loading={rules.isLoading} settings={settings.data} connected={connected} access={can} />
        </TabsContent>
        <TabsContent value="templates" className="mt-4">
          <SmsTemplates templates={templates.data ?? []} loading={templates.isLoading} access={can} onCompose={compose} />
        </TabsContent>
      </Tabs>

      <SmsComposer
        open={!!composer} onOpenChange={(o) => { if (!o) setComposer(null); }} preset={composer?.preset}
        templates={templates.data ?? []} lists={lists.data ?? []} settings={settings.data} balance={balance.data}
        onSent={(id) => { refresh(); setTab("messages"); setOpenCampaign(id); }}
      />
      <SmsSettingsDialog open={settingsOpen} onOpenChange={setSettingsOpen} settings={settings.data} balance={balance.data} />
    </div>
  );
}

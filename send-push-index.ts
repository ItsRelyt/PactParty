import webpush from "npm:web-push@3.6.7";

const SUPABASE_URL = Deno.env.get("SUPABASE_URL")!;
const SERVICE_ROLE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
const VAPID_PUBLIC_KEY = Deno.env.get("VAPID_PUBLIC_KEY")!;
const VAPID_PRIVATE_KEY = Deno.env.get("VAPID_PRIVATE_KEY")!;
const VAPID_SUBJECT = Deno.env.get("VAPID_SUBJECT")!;

webpush.setVapidDetails(VAPID_SUBJECT, VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY);

function restHeaders() {
  return {
    apikey: SERVICE_ROLE_KEY,
    Authorization: `Bearer ${SERVICE_ROLE_KEY}`,
    "Content-Type": "application/json",
  };
}

async function restGet(path: string) {
  const res = await fetch(`${SUPABASE_URL}/rest/v1/${path}`, { headers: restHeaders() });
  if (!res.ok) throw new Error(`REST GET ${path} failed: ${res.status} ${await res.text()}`);
  return res.json();
}

async function restDelete(path: string) {
  const res = await fetch(`${SUPABASE_URL}/rest/v1/${path}`, {
    method: "DELETE",
    headers: restHeaders(),
  });
  if (!res.ok) {
    console.error(`REST DELETE ${path} failed: ${res.status} ${await res.text()}`);
  }
}

async function getSubsForUsers(userIds: string[]) {
  const uniqueIds = [...new Set(userIds)].filter(Boolean);
  if (uniqueIds.length === 0) return [];
  const inList = uniqueIds.map((id) => `"${id}"`).join(",");
  return restGet(
    `push_subscriptions?user_id=in.(${inList})&select=id,user_id,endpoint,p256dh,auth`,
  );
}

async function sendToSubs(subs: any[], payload: { title: string; body: string; url: string }) {
  const body = JSON.stringify(payload);
  await Promise.all(
    subs.map(async (sub) => {
      try {
        await webpush.sendNotification(
          {
            endpoint: sub.endpoint,
            keys: { p256dh: sub.p256dh, auth: sub.auth },
          },
          body,
        );
      } catch (err: any) {
        const statusCode = err?.statusCode ?? err?.status;
        if (statusCode === 404 || statusCode === 410) {
          await restDelete(`push_subscriptions?endpoint=eq.${encodeURIComponent(sub.endpoint)}`);
        } else {
          console.error("push send failed", sub.endpoint, err?.message ?? err);
        }
      }
    }),
  );
}

async function notifyUsers(userIds: string[], payload: { title: string; body: string; url: string }) {
  const subs = await getSubsForUsers(userIds);
  if (subs.length === 0) return;
  await sendToSubs(subs, payload);
}

async function handleComment(record: any) {
  const setRows = await restGet(
    `sets?id=eq.${record.set_id}&select=id,user_id`,
  );
  const setRow = setRows?.[0];
  if (!setRow) return;

  const targets = new Set<string>();
  if (setRow.user_id && setRow.user_id !== record.user_id) {
    targets.add(setRow.user_id);
  }

  const priorComments = await restGet(
    `comments?set_id=eq.${record.set_id}&id=neq.${record.id}&select=user_id`,
  );
  for (const c of priorComments ?? []) {
    if (c.user_id && c.user_id !== record.user_id) targets.add(c.user_id);
  }

  if (targets.size === 0) return;
  await notifyUsers([...targets], {
    title: "New comment",
    body: "Someone commented on a pushup entry.",
    url: "/#home",
  });
}

async function handleReaction(record: any) {
  const setRows = await restGet(`sets?id=eq.${record.set_id}&select=id,user_id`);
  const setRow = setRows?.[0];
  if (!setRow || !setRow.user_id || setRow.user_id === record.user_id) return;

  await notifyUsers([setRow.user_id], {
    title: "New reaction",
    body: "Someone reacted to your pushup entry.",
    url: "/#home",
  });
}

async function handleMessage(record: any) {
  const members = await restGet(
    `pact_members?pact_id=eq.${record.pact_id}&select=user_id`,
  );
  const targets = (members ?? [])
    .map((m: any) => m.user_id)
    .filter((id: string) => id && id !== record.user_id);
  if (targets.length === 0) return;

  await notifyUsers(targets, {
    title: "New message",
    body: "You have a new message in your pact chat.",
    url: "/#chat",
  });
}

async function handleSet(record: any) {
  const pactId = record.pact_id;
  const userId = record.user_id;
  const reps = Number(record.reps) || 0;

  // All sets in this pact prior to and including this insert, ordered chronologically.
  const allSets = await restGet(
    `sets?pact_id=eq.${pactId}&select=user_id,reps,created_at&order=created_at.asc`,
  );

  const totalsBefore: Record<string, number> = {};
  const totalsAfter: Record<string, number> = {};
  let seenThisInsert = false;

  for (const row of allSets ?? []) {
    const isThisRow =
      !seenThisInsert &&
      row.user_id === userId &&
      row.created_at === record.created_at;

    if (!isThisRow) {
      totalsBefore[row.user_id] = (totalsBefore[row.user_id] || 0) + (Number(row.reps) || 0);
    }
    totalsAfter[row.user_id] = (totalsAfter[row.user_id] || 0) + (Number(row.reps) || 0);

    if (isThisRow) seenThisInsert = true;
  }

  // Fallback: ensure this insert is reflected even if created_at match failed (e.g. duplicate timestamps).
  if (!seenThisInsert) {
    totalsAfter[userId] = (totalsAfter[userId] || 0) + reps;
  }

  const userBefore = totalsBefore[userId] || 0;
  const userAfter = totalsAfter[userId] || 0;

  const overtaken: string[] = [];
  for (const [otherUserId, otherTotal] of Object.entries(totalsAfter)) {
    if (otherUserId === userId) continue;
    const otherBefore = totalsBefore[otherUserId] || 0;
    // Was this user ahead of me before, and am I now ahead of them?
    if (otherBefore >= userBefore && otherTotal < userAfter) {
      overtaken.push(otherUserId);
    }
  }

  if (overtaken.length === 0) return;
  await notifyUsers(overtaken, {
    title: "You've been overtaken!",
    body: "Someone just passed your pushup total. Time to catch up!",
    url: "/#board",
  });
}

Deno.serve(async (req: Request) => {
  try {
    const payload = await req.json();
    const { type, table, record } = payload ?? {};

    if (type !== "INSERT" || !record) {
      return new Response(JSON.stringify({ ok: true, skipped: true }), {
        headers: { "Content-Type": "application/json" },
      });
    }

    switch (table) {
      case "comments":
        await handleComment(record);
        break;
      case "reactions":
        await handleReaction(record);
        break;
      case "messages":
        await handleMessage(record);
        break;
      case "sets":
        await handleSet(record);
        break;
      default:
        break;
    }

    return new Response(JSON.stringify({ ok: true }), {
      headers: { "Content-Type": "application/json" },
    });
  } catch (err: any) {
    console.error("send-push error", err?.message ?? err);
    return new Response(JSON.stringify({ ok: false, error: String(err?.message ?? err) }), {
      status: 500,
      headers: { "Content-Type": "application/json" },
    });
  }
});

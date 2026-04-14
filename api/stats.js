/**
 * Vercel Serverless: aggregates from public.rcrm_orders for the dashboard.
 * Env (Vercel → Settings → Environment Variables):
 *   SUPABASE_URL=https://xxxx.supabase.co
 *   SUPABASE_SERVICE_ROLE_KEY=eyJ...   (or anon key if RLS allows SELECT)
 */

const PAGE_SIZE = 1000;
const MAX_ROWS = 50000;

export default async function handler(req, res) {
  if (req.method !== 'GET') {
    res.setHeader('Allow', 'GET');
    return res.status(405).json({ error: 'Method not allowed' });
  }

  const baseUrl = process.env.SUPABASE_URL?.replace(/\/$/, '');
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;

  if (!baseUrl || !key) {
    return res.status(500).json({
      error: 'Missing SUPABASE_URL or SUPABASE_SERVICE_ROLE_KEY on the server',
    });
  }

  try {
    const rows = await fetchAllRows(baseUrl, key);
    const aggregates = buildAggregates(rows);
    res.setHeader('Cache-Control', 's-maxage=60, stale-while-revalidate=300');
    return res.status(200).json({
      meta: {
        rowCount: rows.length,
        fetchedAt: new Date().toISOString(),
      },
      ...aggregates,
    });
  } catch (e) {
    console.error(e);
    return res.status(500).json({
      error: e instanceof Error ? e.message : 'Failed to load stats',
    });
  }
}


async function fetchAllRows(baseUrl, key) {
  const table = 'rcrm_orders';
  const select =
    'id,status,order_type,order_method,delivery_city,created_at,items,custom_fields';
  const all = [];
  let offset = 0;

  while (all.length < MAX_ROWS) {
    const url = `${baseUrl}/rest/v1/${table}?select=${encodeURIComponent(select)}&order=created_at.desc&limit=${PAGE_SIZE}&offset=${offset}`;
    const r = await fetch(url, {
      headers: {
        apikey: key,
        Authorization: `Bearer ${key}`,
        Accept: 'application/json',
      },
    });

    if (!r.ok) {
      const text = await r.text();
      throw new Error(`Supabase ${r.status}: ${text.slice(0, 500)}`);
    }

    const batch = await r.json();
    if (!Array.isArray(batch) || batch.length === 0) break;
    all.push(...batch);
    if (batch.length < PAGE_SIZE) break;
    offset += PAGE_SIZE;
  }

  return all;
}

function buildAggregates(rows) {
  const byStatus = {};
  const byOrderType = {};
  const byOrderMethod = {};
  const byDay = {};
  const cityCounts = {};
  let itemsCount = 0;
  let totalQuantity = 0;

  for (const row of rows) {
    const status = emptyToUnknown(row.status);
    const orderType = emptyToUnknown(row.order_type);
    const orderMethod = emptyToUnknown(row.order_method);
    byStatus[status] = (byStatus[status] || 0) + 1;
    byOrderType[orderType] = (byOrderType[orderType] || 0) + 1;
    byOrderMethod[orderMethod] = (byOrderMethod[orderMethod] || 0) + 1;

    const day = dayKey(row.created_at);
    if (day) byDay[day] = (byDay[day] || 0) + 1;

    const city = (row.delivery_city || '').trim();
    if (city) cityCounts[city] = (cityCounts[city] || 0) + 1;

    const items = row.items;
    if (Array.isArray(items)) {
      itemsCount += items.length;
      for (const it of items) {
        if (it && typeof it === 'object' && 'quantity' in it) {
          totalQuantity += Number(it.quantity) || 0;
        }
      }
    }
  }

  const topCities = Object.entries(cityCounts)
    .sort((a, b) => b[1] - a[1])
    .slice(0, 12)
    .map(([label, value]) => ({ label, value }));

  const dayLabels = Object.keys(byDay).sort();

  return {
    summary: {
      orders: rows.length,
      lineItems: itemsCount,
      units: Math.round(totalQuantity * 100) / 100,
    },
    charts: {
      byStatus: toChartPairs(byStatus),
      byOrderType: toChartPairs(byOrderType),
      byOrderMethod: toChartPairs(byOrderMethod),
      ordersByDay: dayLabels.map((d) => ({ date: d, count: byDay[d] })),
      topCities,
    },
  };
}

function emptyToUnknown(v) {
  const s = (v ?? '').toString().trim();
  return s || '—';
}

function dayKey(iso) {
  if (!iso) return null;
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return null;
  return d.toISOString().slice(0, 10);
}

function toChartPairs(obj) {
  return Object.entries(obj)
    .map(([label, value]) => ({ label, value }))
    .sort((a, b) => b.value - a.value);
}

/** Sample rows for the /admin and /ops screens: realistic, with deliberately long names. Test-only. */
import type { FakeSupabase } from './fake-supabase';

const DAY = 86_400_000;
const ago = (days: number) => new Date(Date.now() - days * DAY).toISOString();
const day = (days: number) => ago(days).slice(0, 10);
const id = (group: string, n: number) => `${group.padEnd(8, '0')}-0000-4000-8000-${String(n).padStart(12, '0')}`;

export const LONG_SUBJECT = 'New message — website quote request from Lorenzo Giordano-Fitzgerald (Lorenzo Giordano-Fitzgerald)';
export const LEAD = id('1ead', 1);
export const LAUNCH = id('1a', 1);
export const CAMPAIGN = id('ca', 1);
export const V1_SITE = id('51', 1);
export const TICKET = id('5a', 2);

const BUSINESSES = ['Lakeshore Heating, Cooling & Plumbing Services Ltd.', 'Studio North', 'Marlborough Physiotherapy and Sports Medicine Clinic', 'Rae’s'];

/** `owner` is the signed-in admin; `siteId` is their agent-built site. */
export function seedDashboards(db: FakeSupabase, owner: string, siteId: string) {
  const people = BUSINESSES.map((business_name, n) => ({
    id: id('0e', n + 1), email: `bartholomew.montgomery-${n}@${n % 2 ? 'studio.example.com' : 'lakeshore-heating-and-cooling.example.com'}`,
    business_name, is_admin: false, is_banned: n === 3, created_at: ago(n * 9),
  }));
  db.table('users').push(...people);
  db.table('user_subscriptions').push(...people.slice(0, 2).map((p, n) => ({
    user_id: p.id, subscription_status: n ? 'past_due' : 'active', subscription_plan: n ? 'basic' : 'pro', billing_interval: 'monthly',
    stripe_subscription_id: `sub_${n}`, current_period_end: ago(-20), created_at: ago(60),
  })));

  // A classic site made by the AI onboarding, whose editor tab was closed before it saved a draft.
  db.table('sites').push({
    id: V1_SITE, user_id: owner, site_slug: 'Marlborough Physiotherapy and Sports Medicine Clinic', selected_template_id: 'custom_ai', engine: 'blocks_v1',
    business_type: 'services', category: 'general', design_data: { siteTitle: 'Marlborough Physiotherapy' }, business_profile: {}, is_published: false,
    published_domain: null, custom_domain: null, created_at: ago(50), updated_at: ago(40), deleted_at: null, shop_enabled: true, marketing_enabled: true,
  }, ...people.map((p, n) => ({
    id: id('52', n + 1), user_id: p.id, site_slug: p.business_name, selected_template_id: 'atlas', engine: 'blocks_v1', design_data: {}, business_profile: {},
    is_published: n % 2 === 0, published_domain: n % 2 ? null : `lakeshore-heating-and-cooling-${n}`, custom_domain: null, created_at: ago(n * 20), updated_at: ago(n), deleted_at: null,
  })));
  db.table('pages').push({
    id: id('9a', 1), site_id: V1_SITE, slug: 'home', title: 'Home', nav_order: 0, is_visible_in_nav: true, updated_at: ago(40), created_at: ago(50),
    design_data: { blocks: ['hero', 'booking', 'productGrid', 'blog', 'menu', 'events', 'membershipGate', 'chatSupport'].map((type, n) => ({ id: `b${n}`, type, data: {} })) },
  });

  for (const site_id of [siteId, V1_SITE]) {
    db.table('site_inbox_addresses').push({ id: id('ad', db.table('site_inbox_addresses').length + 1), site_id, address: 'hello@marlborough-physiotherapy-and-sports-medicine.kswd.ca', kind: 'kswd_subdomain', is_primary: true, is_active: true, created_at: ago(30) });
    db.table('products').push(...['Architectural shingle replacement bundle (30 pack)', 'Gift card'].map((name, n) => ({
      id: id(`f${site_id[0]}`, n + 1), site_id, name, slug: `p-${n}`, description: 'A sample product.', price_cents: 129900, currency: 'CAD', images: [], variants: [], inventory_count: n ? null : 3,
      is_active: true, is_archived: false, status: 'published', sort_order: n, created_at: ago(9), updated_at: ago(9),
    })));
    db.table('orders').push(...[1, 2, 3].map((n) => ({
      id: id(`0d${site_id[0]}`, n), site_id, items: [{ name: 'Architectural shingle replacement bundle (30 pack)', quantity: n, price_cents: 129900 }], subtotal_cents: 129900 * n, total_cents: 146787 * n,
      customer_name: 'Bartholomew Montgomery-Fitzgerald', customer_email: people[0].email, customer_phone: '(905) 555-0199', shipping_address: { line1: '1200 Lakeshore Road West', city: 'Oakville', province: 'ON', postal_code: 'L6K 1E2' },
      status: n === 1 ? 'pending' : 'processing', payment_method: 'stripe', payment_status: n === 1 ? 'pending' : 'paid', created_at: ago(n), updated_at: ago(n),
    })));
    db.table('booking_services').push({ id: id(`b5${site_id[0]}`, 1), site_id, name: 'Initial assessment and personalised treatment plan', description: 'An hour with a physiotherapist.', duration_minutes: 60, price_cents: 14500, currency: 'CAD', is_active: true, is_archived: false, status: 'published', sort_order: 0, created_at: ago(9) });
    db.table('bookings').push(...[-3, -1, 2].map((d, n) => ({
      id: id(`b6${site_id[0]}`, n + 1), site_id, service_id: id(`b5${site_id[0]}`, 1), booking_date: day(d), start_time: '09:00:00', end_time: '10:00:00', customer_name: 'Bartholomew Montgomery-Fitzgerald', customer_email: people[0].email,
      customer_phone: '(905) 555-0199', status: n ? 'confirmed' : 'pending', payment_method: 'none', payment_status: 'pending', notes: null, created_at: ago(5), updated_at: ago(5),
    })));
    db.table('blog_posts').push({ id: id(`b1${site_id[0]}`, 1), site_id, title: 'How to spot hail damage before it becomes a very expensive leak', slug: 'hail', excerpt: 'Look up after a storm.', content: '<p>Look up.</p>', is_published: true, is_archived: false, tags: ['roofing', 'maintenance'], published_at: ago(3), sort_order: 0, created_at: ago(3), updated_at: ago(3) });
    db.table('events').push({ id: id(`e1${site_id[0]}`, 1), site_id, title: 'Free Saturday-morning running clinic and gait assessment', event_date: day(-9), date_display: 'Saturday', description: 'Bring shoes.', sort_order: 0, created_at: ago(3), updated_at: ago(3) });
    db.table('membership_packages').push({ id: id(`d1${site_id[0]}`, 1), site_id, name: 'Annual unlimited family membership', description: 'Everything.', price_cents: 99900, currency: 'CAD', billing_interval: 'yearly', trial_days: 14, features: ['Unlimited visits', 'Guest passes'], is_active: true, sort_order: 0, created_at: ago(3), updated_at: ago(3) });
    db.table('members').push({ id: id(`d2${site_id[0]}`, 1), site_id, name: 'Bartholomew Montgomery-Fitzgerald', email: people[0].email, status: 'active', package_id: id(`d1${site_id[0]}`, 1), subscription_status: 'active', created_at: ago(3), updated_at: ago(3) });
    db.table('site_media').push({ id: id(`d3${site_id[0]}`, 1), site_id, user_id: owner, url: '/templates/airy.png', file_name: 'a-finished-roof-on-lakeshore-road-west-in-oakville-ontario.png', original_filename: 'a-finished-roof-on-lakeshore-road-west-in-oakville-ontario.png', media_type: 'image', mime_type: 'image/png', size_bytes: 2_400_000, created_at: ago(3) });
    db.table('marketing_campaigns').push({
      id: site_id === siteId ? CAMPAIGN : id('ca', 2), site_id, created_by: owner, name: 'Emergency roof repair — Oakville, Burlington and Mississauga', channel: 'google_ads', campaign_type: 'search', status: site_id === siteId ? 'active' : 'pending_approval',
      content: { headlines: ['Emergency Roof Repair', 'Free Quotes Today', 'Licensed & Insured'], descriptions: ['Family-owned crews with written warranties.', 'Call now for a free quote.'], keywords: ['emergency roof repair oakville'], final_url: 'https://northline.kswd.ca/emergency-roof-repair-oakville' },
      targeting: { locations: ['Oakville, ON'] }, daily_budget_cents: 2500, total_budget_cents: 75000, spent_cents: 31234, start_date: day(10), end_date: null, impressions: 12034, clicks: 412, conversions: 19, ctr: 0.0342, cpc_cents: 76, ai_generated: true,
      ai_rationale: 'Searches for emergency repair spike after storms.', external_campaign_id: '12345678901234567890', approved_at: ago(11), launched_at: ago(10), created_at: ago(12), updated_at: ago(1),
    });
    db.table('shop_customers').push({ id: id(`c1${site_id[0]}`, 1), site_id, name: 'Bartholomew Montgomery-Fitzgerald', first_name: 'Bartholomew', last_name: 'Montgomery-Fitzgerald', phone: '(905) 555-0199', email: people[0].email, created_at: ago(9), updated_at: ago(9) });
  }

  // ── Ops ──────────────────────────────────────────────────────────────────
  const subjects = ['See roofer_one, exteriors.daily.42 and more in your feed', LONG_SUBJECT, 'Re: Test', 'https://an-unbroken-link.example.com/with/a/very/long/path?and=a&long=query-string-that-never-wraps'];
  db.table('support_requests').push(...subjects.map((subject, n) => ({
    id: id('5a', n + 1), thread_id: null, mailbox_user_id: null, direction: 'inbound', from_email: people[0].email, from_name: n % 2 ? 'Lorenzo Giordano-Fitzgerald' : null, to_addrs: ['support@example.com'], cc_addrs: [], bcc_addrs: [], reply_to_addrs: [],
    participants: `${people[0].email} support@example.com`, subject, body_text: `${subject}\n\nHello there.`, body_html: `<table width="720"><tr><td>${subject}</td></tr></table>`, attachments: [], status: 'open', priority: n ? 'normal' : 'urgent', is_read: n > 1, message_count: 2,
    last_snippet: 'Hello there, I would like to talk about a website for our three clinics.', last_message_at: ago(n), last_inbound_at: ago(n), trashed_at: null, created_at: ago(n), updated_at: ago(n),
  })));
  db.table('launch_requests').push(...people.map((p, n) => ({
    id: n ? id('1a', n + 1) : LAUNCH, name: 'Bartholomew Montgomery-Fitzgerald', email: p.email, phone: '(905) 555-0199', business_name: p.business_name, business_type: 'services', sub_category: 'HVAC', pages: ['Home', 'Services', 'Emergency repairs', 'Contact'],
    logo_status: 'have', domain_status: 'own', launch_timing: 'asap', budget_band: '1000-2500', preferred_days: ['Mon'], preferred_times: ['Morning'], description: 'We need a site for three locations, with online booking and a gallery of recent work.',
    status: ['new', 'contacted', 'building', 'live'][n], assignee_user_id: n ? owner : null, site_id: n ? id('52', n + 1) : siteId, launch_token: n ? null : 'tok', created_at: ago(n), updated_at: ago(n),
  })));
  db.table('leads').push(...people.map((p, n) => ({
    id: n ? id('1ead', n + 1) : LEAD, contact_name: 'Bartholomew Montgomery-Fitzgerald', person_role: 'Owner', business_name: p.business_name, email: p.email, phone: '(905) 555-0199', website: 'https://www.lakeshore-heating-and-cooling.example.com/services/emergency',
    has_existing_website: true, industry: 'HVAC', city: 'Oakville', region: 'ON', address: '1200 Lakeshore Road West', source: 'cold_outreach', source_detail: 'Google Maps', status: ['new', 'contacted', 'qualified', 'won'][n], assignee_user_id: owner,
    onboarding_amount_cents: n * 50000, notes: 'Site is slow on phones.', tags: ['hvac', 'oakville'], enrichment: null, created_at: ago(n * 3), updated_at: ago(n),
  })));
  db.table('lead_contact_events').push({ id: id('1e', 1), lead_id: LEAD, kind: 'email', occurred_at: ago(2), outcome: 'no_answer', notes: 'Sent the audit with the three screenshots.', created_by_user_id: owner, created_at: ago(2), updated_at: ago(2) });
  db.table('lead_discovery_queries').push({ id: id('1d', 1), niche: 'heating contractors', city: 'Oakville', region: 'ON', enabled: true, page_index: 1, total_results_seen: 40, last_run_at: ago(1), created_at: ago(9), updated_at: ago(1) });
  db.table('lead_prospects').push(...people.map((p, n) => ({
    id: id('19', n + 1), place_id: `place-${n}`, name: p.business_name, niche: 'heating contractors', formatted_address: '1200 Lakeshore Road West, Oakville, ON L6K 1E2, Canada', city: 'Oakville', region: 'ON', phone: '(905) 555-0199', website: 'https://www.lakeshore-heating-and-cooling.example.com',
    business_types: ['plumber'], discovered_via_query_id: id('1d', 1), discovered_at: ago(n), audit_status: 'completed', audit_completed_at: ago(n), perf_score: 31, seo_score: 72, best_practices_score: 60, accessibility_score: 81, mobile_load_seconds: 9.4, uses_https: false,
    failed_audits: ['viewport'], cms: 'WordPress', cms_confidence: 'high', pitch_angles: ['Takes over nine seconds to load on a phone', 'No secure connection'], pitch_strength: 80 - n, dismissed_at: null, promoted_lead_id: null, created_at: ago(n), updated_at: ago(n),
  })));
  db.table('lead_site_generations').push({ id: id('19e', 1), lead_id: LEAD, site_id: siteId, launch_request_id: LAUNCH, status: 'completed', prompt: 'A modern site for a family-owned heating company with a focus on emergency service.', error: null, created_at: ago(2), completed_at: ago(2), enrichment: null });
  db.table('lead_autopilot').push({ id: id('1f', 1), lead_id: LEAD, status: 'active', channels: { email: true, sms: false }, max_touches: 5, min_hours_between_touches: 48, touches_sent: 2, next_action_at: ago(-1), last_action_at: ago(1), last_decision: null, created_at: ago(4), updated_at: ago(1) });
  db.table('lead_autopilot_events').push({ id: id('1f1', 1), autopilot_id: id('1f', 1), lead_id: LEAD, kind: 'email_sent', summary: 'Sent the second follow-up with a link to the preview site and a short note about load times.', created_at: ago(1) });
  db.table('ops_tickets').push(...['Update the emergency-repairs page copy for all three locations', 'Fix DNS', 'Investigate https://an-unbroken-link.example.com/with/a/very/long/path', 'Ship it'].map((name, n) => ({
    id: id('71', n + 1), name, description: 'Details here.', status: ['todo', 'backlog', 'in_progress', 'done'][n], priority: ['high', 'low', 'medium', 'low'][n], assignee_user_id: owner, created_by_user_id: owner, client_tag: n % 2 ? null : BUSINESSES[0], sort_order: n, created_at: ago(n), updated_at: ago(n),
  })));
  db.table('ops_ticket_logs').push({ id: 1, ticket_id: id('71', 1), ticket_name: 'Update the emergency-repairs page copy for all three locations', actor_user_id: owner, actor_email: 'owner@example.com', action: 'updated', field_name: 'status', old_value: 'todo', new_value: 'in_progress', old_label: 'To do', new_label: 'In progress', created_at: ago(1) });
  db.table('moderation_events').push({ id: id('30', 1), site_id: siteId, user_id: people[0].id, content_type: 'image', content_ref: 'https://storage.example.com/site-media/a-very-long-object-path/that-does-not-wrap/original-upload-from-phone.jpeg', content_hash: 'a'.repeat(64), detection_method: 'openai_moderation', severity: 'high', action_taken: 'blocked', raw_response: { flagged: true }, reviewed_at: null, created_at: ago(1) });
  db.table('accounting_categories').push({ id: id('ac', 1), name: 'Software & subscriptions', color: '#38bdf8', created_at: ago(90) });
  db.table('accounting_entries').push(...[1, 2, 3].map((n) => ({ id: id('ae', n), type: n % 2 ? 'expense' : 'income', source: 'manual', title: 'Annual hosting and content delivery network invoice', description: null, amount_cents: 1234567, tax_cents: 160493, tax_type: 'HST', currency: 'CAD', category: 'Software & subscriptions', date: day(n * 4), is_auto: false, invoice_filename: null, created_at: ago(n), updated_at: ago(n) })));
  db.table('accounting_recurring').push({ id: id('a2', 1), type: 'expense', title: 'Team email and shared documents subscription', amount_cents: 12000, tax_cents: 1560, tax_type: 'HST', currency: 'CAD', category: 'Software & subscriptions', frequency: 'monthly', start_date: day(200), next_due_date: day(-6), is_active: true, requires_invoice: true, created_at: ago(200), updated_at: ago(3) });
  const kinds = ['user_signup', 'site_create', 'site_edit', 'site_publish', 'subscription_upgrade'];
  db.table('analytics_events').push(...Array.from({ length: 60 }, (_, n) => ({ id: id('a7', n), event_type: kinds[n % 5], user_id: people[n % 4].id, site_id: id('52', (n % 4) + 1), metadata: {}, created_at: ago(n / 2) })));
}

// Ad tags injected into every page's <head>. Sends what the Webflow site's custom
// code sent, keyed on the page instead of on classes the canvas would have to carry:
// AddToCart on a click of any link to the trial route (viewContentRoute), Lead on a
// submit that counts as a lead (onLead below). With live=false (staging) the tags load
// but send nothing: Google gets no config call, Meta skips PageView and its automatic
// button-click events.
// The Marketech tracker (our own tracking hub, as on Webflow) loads in production only, from
// its fixed CDN URL and with Webflow's config: `destinations: { google: {} }` is the object the
// tracker fills with gclid/gbraid/wbraid and the GA client id on every event; without it the hub
// gets none of them.
// Viewed Page once it loads, Link Clicked on a link to the trial route, and Form Submitted
// with the form's named fields on a lead submit, whose email identifies the visitor and notifies
// the team. The canvas inputs `company` and `website` go out as Webflow's form sent them
// (`company_name`, `website_url`), so one Klaviyo flow reads both sites' leads.

// A submit is a lead when its email passes the rule the canvas Trial and Demo logic
// enforces (the forms are novalidate, and the browser's own type=email check is looser:
// it accepts a@b), once per email per page load, like Webflow's form that turned into a
// success message. `call` runs with the email in `v`. Meta and the tracker share this rule.
// A test checks the canvas forms still use LEAD_EMAIL, so a publish that changes it fails CI.
export const LEAD_EMAIL = String.raw`/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/`;
const onLead = (call) => String.raw`(function(){var sent={};document.addEventListener('submit',function(e){var q=e.target.querySelector&&e.target.querySelector('input[type=email],input[name=email]'),v=q&&q.value.trim(),k=v&&v.toLowerCase();if(!v||!${LEAD_EMAIL}.test(v)||sent[k])return;sent[k]=1;` + call + `},true);})();`;

export function trackingHead({ metaPixelId, googleAdsId, viewContentRoute, marketechWriteKey, marketechHubUrl }, live) {
  const out = [];
  if (live && marketechWriteKey) {
    const route = JSON.stringify(viewContentRoute || null);
    out.push(
      `<script>(function(){var k=${JSON.stringify(marketechWriteKey)},h=${JSON.stringify(marketechHubUrl)};
if(!window.Marketech){var M=window.Marketech=[];window.MarketechQueue=[];['track','group','identify','page'].forEach(function(m){M[m]=function(){var a=[].slice.call(arguments);a.unshift(m);MarketechQueue.push(a);return M}});var s=document.createElement('script');s.src='https://d2xo6khwzbhes8.cloudfront.net/ft/analytics.js';s.async=true;s.onload=function(){window.Marketech.init(h,k,{userHashingEnabled:true,identifiableProperties:['email','first_name','last_name'],destinations:{google:{}},onInit:function(){window.Marketech.track('Viewed Page')}})};document.head.appendChild(s)}
var r=${route};
if(r)document.addEventListener('click',function(e){var a=e.target.closest&&e.target.closest('a[href]');if(a&&a.pathname.indexOf(r)===0)window.Marketech.track('Link Clicked',{href:a.href,text:(a.textContent||'').trim().replace(/\\s+/g,' ')});},true);})();
${onLead(`var p={},n={company:'company_name',website:'website_url'};[].forEach.call(e.target.elements||[],function(x){if(x.name&&x.type!=='submit')p[n[x.name]||x.name]=(x.value||'').trim()});p.email=v;window.Marketech.track('Form Submitted',p);`)}</script>`,
    );
  }
  if (googleAdsId) {
    // Staging skips the config call: with it, the Ads account's automatic events
    // (page_view, form_start, form_submit, form-data) fire whatever
    // send_page_view or ga-disable say. Without it gtag.js loads and sends nothing.
    const run = live ? `gtag('js',new Date());gtag('config','${googleAdsId}');` : '';
    out.push(
      `<script async src="https://www.googletagmanager.com/gtag/js?id=${googleAdsId}"></script>`,
      `<script>window.dataLayer=window.dataLayer||[];function gtag(){dataLayer.push(arguments);}${run}</script>`,
    );
  }
  if (metaPixelId) {
    const route = JSON.stringify(viewContentRoute);
    const events = live
      ? `fbq('track','PageView');
${viewContentRoute ? `if(location.pathname.indexOf(${route})===0)fbq('track','ViewContent');
document.addEventListener('click',function(e){var a=e.target.closest&&e.target.closest('a[href]');if(a&&a.pathname.indexOf(${route})===0)fbq('track','AddToCart');},true);\n` : ''}${onLead(`fbq('track','Lead');`)}`
      : `fbq('set','autoConfig',false,'${metaPixelId}');`;
    out.push(
      `<script>!function(f,b,e,v,n,t,s){if(f.fbq)return;n=f.fbq=function(){n.callMethod?n.callMethod.apply(n,arguments):n.queue.push(arguments)};if(!f._fbq)f._fbq=n;n.push=n;n.loaded=!0;n.version='2.0';n.queue=[];t=b.createElement(e);t.async=!0;t.src=v;s=b.getElementsByTagName(e)[0];s.parentNode.insertBefore(t,s)}(window,document,'script','https://connect.facebook.net/en_US/fbevents.js');
${live ? '' : events}fbq('init','${metaPixelId}');
${live ? events : ''}</script>`,
    );
  }
  return out.join('\n');
}

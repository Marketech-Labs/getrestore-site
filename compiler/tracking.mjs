// Ad tags injected into every page's <head>. Sends what the Webflow site's custom
// code sent, keyed on the page instead of on classes the canvas would have to carry:
// AddToCart on a click of any link to the trial route (viewContentRoute), Lead on a
// submit of any form whose fields are valid (the forms are novalidate, so an invalid
// email still fires submit). With live=false (staging) the tags load but send nothing:
// Google gets no config call, Meta skips PageView and its automatic button-click events.
export function trackingHead({ metaPixelId, googleAdsId, viewContentRoute }, live) {
  const out = [];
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
document.addEventListener('click',function(e){var a=e.target.closest&&e.target.closest('a[href]');if(a&&a.pathname.indexOf(${route})===0)fbq('track','AddToCart');},true);\n` : ''}document.addEventListener('submit',function(e){if(e.target.checkValidity&&e.target.checkValidity())fbq('track','Lead');},true);`
      : `fbq('set','autoConfig',false,'${metaPixelId}');`;
    out.push(
      `<script>!function(f,b,e,v,n,t,s){if(f.fbq)return;n=f.fbq=function(){n.callMethod?n.callMethod.apply(n,arguments):n.queue.push(arguments)};if(!f._fbq)f._fbq=n;n.push=n;n.loaded=!0;n.version='2.0';n.queue=[];t=b.createElement(e);t.async=!0;t.src=v;s=b.getElementsByTagName(e)[0];s.parentNode.insertBefore(t,s)}(window,document,'script','https://connect.facebook.net/en_US/fbevents.js');
${live ? '' : events}fbq('init','${metaPixelId}');
${live ? events : ''}</script>`,
    );
  }
  return out.join('\n');
}

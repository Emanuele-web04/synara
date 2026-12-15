/**
 * The agent's HTML only ever runs inside an opaque-origin frame (`sandbox`
 * without `allow-same-origin`), loaded from `srcdoc` so no URL (and no auth
 * token in one) is visible to it. This policy is the first element of that
 * document, ahead of every agent byte, so it governs all of the page's own
 * scripts and styles. It allows inline code and data: media while blocking
 * remote resource fetches. A document can only add policies, never relax this one.
 *
 * The surrounding host controls frame navigation. Desktop uses the native
 * navigation guard. Public artifacts set frame-src on the outer document.
 * The trusted bootstrap removes WebRTC constructors before agent scripts.
 */
export const INLINE_VISUAL_CONTENT_SECURITY_POLICY = [
  "default-src 'none'",
  "script-src 'unsafe-inline'",
  "style-src 'unsafe-inline'",
  "img-src data: blob:",
  "font-src data:",
  "media-src data: blob:",
  "connect-src 'none'",
  "frame-src 'none'",
  "child-src 'none'",
  "worker-src 'none'",
  "object-src 'none'",
  "manifest-src 'none'",
  "base-uri 'none'",
  "form-action 'none'",
].join("; ");

export const STOPPED_METHOD = "synara/notifications/visual-stopped";

// WebRTC ICE bypasses connect-src. Remove capabilities before untrusted markup;
// stop parsing if a runtime cannot enforce that boundary.
export const DISABLE_WEBRTC_SCRIPT = `try{["RTCPeerConnection","webkitRTCPeerConnection","mozRTCPeerConnection","RTCIceGatherer","RTCIceTransport","RTCDtlsTransport","RTCRtpSender","RTCRtpReceiver","RTCSctpTransport","RTCQuicTransport"].forEach(function(name){Object.defineProperty(window,name,{value:undefined,writable:false,configurable:false});});}catch(error){window.stop();document.documentElement.replaceChildren();post({jsonrpc:"2.0",method:${JSON.stringify(STOPPED_METHOD)}});return;}`;

// Replaces storage that the opaque origin refuses with an in-memory stand-in
// so ordinary page code keeps working.
export const MEMORY_STORAGE_SCRIPT = `function memoryStorage(){var items=new Map();return{get length(){return items.size;},key:function(index){var keys=Array.from(items.keys());return index>=0&&index<keys.length?keys[index]:null;},getItem:function(key){key=String(key);return items.has(key)?items.get(key):null;},setItem:function(key,value){items.set(String(key),String(value));},removeItem:function(key){items.delete(String(key));},clear:function(){items.clear();}};}["localStorage","sessionStorage"].forEach(function(name){try{window[name].getItem("");}catch(error){try{Object.defineProperty(window,name,{value:memoryStorage(),configurable:true});}catch(ignored){}}});`;

const HTML_FILE_PREVIEW_BOOTSTRAP_SCRIPT = `(function(){
var parentWindow=window.parent;
function post(message){if(parentWindow&&parentWindow!==window)parentWindow.postMessage(message,"*");}
${DISABLE_WEBRTC_SCRIPT}
${MEMORY_STORAGE_SCRIPT}
document.addEventListener("click",function(event){if(!event.isTrusted||event.defaultPrevented)return;var path=event.composedPath(),anchor=null;for(var i=0;i<path.length;i++){var node=path[i];if(node&&node.matches&&node.matches("a[href]")){anchor=node;break;}}if(!anchor)return;var href=anchor.getAttribute("href")||"";event.preventDefault();if(href.charAt(0)==="#"){var id=href.slice(1);try{id=decodeURIComponent(id);}catch(ignored){}var target=id.length>0?document.getElementById(id):null;if(target)target.scrollIntoView();}},true);
})();`;

export const LEADING_DOCTYPE = /^﻿?\s*<!doctype[^>]*>/i;

/**
 * The `srcdoc` for a standalone workspace HTML file preview. The CSP and
 * bootstrap come before every byte of the file so even a page starting with
 * `<script>` runs under the policy, while leaving the file's own styles and
 * color scheme untouched.
 */
export function buildHtmlFilePreviewDocument(html: string): string {
  return [
    "<!doctype html>",
    `<meta http-equiv="Content-Security-Policy" content="${INLINE_VISUAL_CONTENT_SECURITY_POLICY}">`,
    '<meta http-equiv="x-dns-prefetch-control" content="off">',
    `<script>${HTML_FILE_PREVIEW_BOOTSTRAP_SCRIPT}</script>`,
    html.replace(LEADING_DOCTYPE, ""),
  ].join("");
}

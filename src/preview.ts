import {
    createServer,
    type IncomingMessage,
    type OutgoingHttpHeaders,
    request,
    type Server,
    type ServerResponse,
} from "node:http";
import { type AddressInfo, connect, type Socket } from "node:net";
import { PICK_LIMITS, PICK_STYLES } from "./design-pick.ts";

// The panel's preview of an app a task runs (a dev server on this machine). Each app gets a proxy
// on a port of its own, so its code runs in an origin apart from the panel's and never reaches
// the panel's session; the proxy lets the panel frame it and adds a script that reports where
// the page is and lets a person pick an element to show the agent.

export const AGENT_PATH = "/__olimp_preview__.js";
const PROXIES_MAX = 8;
const IDLE_MS = 30 * 60_000;
const LOOPBACK = new Set(["localhost", "127.0.0.1", "[::1]", "0.0.0.0"]);
// A page larger than this is passed through without the script rather than held in memory.
const HTML_MAX = 5 * 1024 * 1024;

// Whether a request's Host names this machine. Dev servers guard against DNS rebinding by their
// Host; the proxy rewrites it, so it checks first itself.
export function loopbackHost(host: string | undefined): boolean {
    const match = /^(\[[^\]]*\]|[^:[\]]+)(?::\d{1,5})?$/.exec(host ?? "");
    return !!match && LOOPBACK.has((match[1] ?? "").toLowerCase());
}

// An http address on this machine, as typed: `3000`, `localhost:3000/path` or a whole URL.
export function parseTarget(raw: string): URL | null {
    const typed = raw.trim();
    let url: URL;
    try {
        url = new URL(
            /^\d{2,5}$/.test(typed)
                ? `http://localhost:${typed}`
                : /^[a-z][a-z+.-]*:\/\//i.test(typed)
                  ? typed
                  : `http://${typed}`,
        );
    } catch {
        return null;
    }
    if (url.protocol !== "http:" || !LOOPBACK.has(url.hostname) || url.username || url.password)
        return null;
    if (url.hostname === "0.0.0.0") url.hostname = "localhost";
    return url;
}

// Where the script goes: as early as the parser allows, before the app's own scripts can throw.
export function injectAgent(html: string): string {
    const tag = `<script src="${AGENT_PATH}"></script>`;
    const head = /<head\b[^>]*>/i.exec(html) ?? /<html\b[^>]*>/i.exec(html);
    if (!head) return tag + html;
    const at = head.index + head[0].length;
    return html.slice(0, at) + tag + html.slice(at);
}

// The same on the page's bytes: read one byte to one character, so a page in another encoding
// than UTF-8 comes out unchanged but for the ASCII tag.
export const injectAgentBytes = (page: Buffer): Buffer =>
    Buffer.from(injectAgent(page.toString("latin1")), "latin1");

// The app may forbid framing; only the panel's origin is let in, the rest of its policy stays.
export function allowFraming(headers: OutgoingHttpHeaders, parent: string): void {
    const frameOptions = headers["x-frame-options"];
    delete headers["x-frame-options"];
    const csp = headers["content-security-policy"];
    const framed = (Array.isArray(csp) ? csp : csp === undefined ? [] : [String(csp)]).some(
        (policy) => /(^|;)\s*frame-ancestors\b/i.test(policy),
    );
    // X-Frame-Options was the only rule: dropped bare, any page could frame the app through the
    // proxy, so it becomes the same rule plus the panel.
    if (frameOptions !== undefined && !framed) {
        const self = /^\s*sameorigin\s*$/i.test(String(frameOptions)) ? "'self' " : "";
        const rule = `frame-ancestors ${self}${parent}`;
        const own: string = "content-security-policy";
        headers[own] =
            csp === undefined ? rule : [...(Array.isArray(csp) ? csp : [String(csp)]), rule];
        return;
    }
    for (const name of ["content-security-policy", "content-security-policy-report-only"]) {
        const value = headers[name];
        if (value === undefined) continue;
        const policies = (Array.isArray(value) ? value : [String(value)]).map((policy) =>
            policy
                .split(";")
                .map((d) => d.trim())
                .filter((d) => d && !/^frame-ancestors\b/i.test(d))
                .concat(`frame-ancestors ${parent}`)
                .join("; "),
        );
        headers[name] = policies;
    }
}

interface Proxy {
    server: Server;
    origin: string;
    target: URL;
    parent: string;
    used: number;
    sockets: number;
}

const proxies = new Map<string, Proxy>();
let sweeper: ReturnType<typeof setInterval> | null = null;

// The panel's origin and the app's real one, so addresses name the dev server, not the proxy.
// The script reports where the page is; in Design Mode a click picks an element instead of acting
// on the page, and the picked ones carry numbered marks that follow them as the page scrolls,
// resizes or moves to another of its pages. Every field it posts is cut to PICK_LIMITS here, and
// again where the panel takes it in.
export function agentScript(parent: string, upstream: string, down: boolean): string {
    return `(function(){
var parent=${JSON.stringify(parent)},upstream=${JSON.stringify(upstream)},L=${JSON.stringify(PICK_LIMITS)},ST=${JSON.stringify(PICK_STYLES)};
if(window.top===window||window.__olimpPreview)return;window.__olimpPreview=1;
function post(m){m.source="olimp-preview";try{window.parent.postMessage(m,parent)}catch(e){}}
${down ? 'post({type:"unreachable"});return;' : ""}
function cut(s,n){return String(s==null?"":s).slice(0,n)}
function here(){return upstream+location.pathname+location.search+location.hash}
function page(){var h=location.hash;return location.pathname+location.search+(/^#[!/]/.test(h)?h:"")}
function report(how){post({type:"location",url:cut(here(),L.url),title:cut(document.title,200),how:how})}
["pushState","replaceState"].forEach(function(n){var o=history[n];history[n]=function(){var r=o.apply(this,arguments);report(n==="pushState"?"push":"replace");return r}});
addEventListener("popstate",function(){report("pop")});addEventListener("hashchange",function(){report("pop")});
var picking=false,box=null,layer=null,marks=[],focus=null,last="",timer=0,hovered=null,designKey="",doc=Math.random().toString(36).slice(2,8),next=1,fresh={},tapAt=0,downX=0,downY=0;
var BORING={"none":1,"normal":1,"auto":1,"0px":1,"rgba(0, 0, 0, 0)":1,"start":1,"stretch":1};
function esc(s){return window.CSS&&CSS.escape?CSS.escape(s):s}
function selector(el){var parts=[];while(el&&el.nodeType===1&&el!==document.documentElement&&parts.length<6){if(el.id){parts.unshift("#"+esc(el.id));break}
var part=el.tagName.toLowerCase()+[].slice.call(el.classList,0,2).map(function(c){return "."+esc(c)}).join("");var p=el.parentElement;
if(p){var same=[].filter.call(p.children,function(c){return c.tagName===el.tagName});if(same.length>1)part+=":nth-of-type("+(same.indexOf(el)+1)+")"}
parts.unshift(part);el=p}return parts.join(" > ")}
function comp(name,file,line){return{name:cut(name,L.name),file:cut(file,L.file),line:+line||0}}
function components(el){var out=[];try{
var k=Object.keys(el).filter(function(k){return k.indexOf("__reactFiber$")===0||k.indexOf("__reactInternalInstance$")===0})[0];
if(k){for(var f=el[k],g=0;f&&out.length<L.components&&g<200;f=f.return,g++){var t=f.type;if(!t||typeof t==="string")continue;var inner=t.render||t.type||t;
var name=t.displayName||inner.displayName||inner.name;if(!name||typeof name!=="string")continue;var s=f._debugSource;
if(out.length&&out[out.length-1].name===name)continue;out.push(comp(name,s&&s.fileName,s&&s.lineNumber))}return out}
var v=el;while(v&&!v.__vueParentComponent&&!v.__vue__)v=v.parentElement;if(!v)return out;
if(v.__vueParentComponent){for(var c=v.__vueParentComponent;c&&out.length<L.components;c=c.parent){var ty=c.type||{};if(ty.__name||ty.name)out.push(comp(ty.__name||ty.name,ty.__file,0))}}
else{for(var i=v.__vue__;i&&out.length<L.components;i=i.$parent){var o=i.$options||{};if(o.name||o._componentTag)out.push(comp(o.name||o._componentTag,o.__file,0))}}
}catch(e){}return out}
function styles(el){var out={};try{var cs=getComputedStyle(el);ST.forEach(function(n){var v=cs.getPropertyValue(n).trim();if(v&&!BORING[v])out[n]=cut(v,L.style)})}catch(e){}return out}
function rect(el){var r=el.getBoundingClientRect();return{x:Math.round(r.left),y:Math.round(r.top),width:Math.round(r.width),height:Math.round(r.height),viewportWidth:innerWidth,viewportHeight:innerHeight}}
function own(n){return n===box||(layer&&layer.contains(n))}
function markOf(el){for(var i=0;i<marks.length;i++)if(marks[i].el===el)return marks[i];for(var k in fresh)if(fresh[k]===el)return{id:k};return null}
function hover(el){hovered=el;if(!box)return;if(!el||markOf(el)){box.style.display="none";return}var r=el.getBoundingClientRect();
box.style.display="block";box.style.left=r.left+"px";box.style.top=r.top+"px";box.style.width=r.width+"px";box.style.height=r.height+"px"}
function target(e){var el=e.target;if(el&&el.nodeType!==1)el=el.parentElement;if(!el||own(el)||el===document.documentElement)return null;return el}
function move(e){var el=target(e);if(el!==hovered)hover(el)}
function block(e){e.preventDefault();e.stopPropagation();e.stopImmediatePropagation&&e.stopImmediatePropagation()}
function pick(el){if(!el)return;var known=markOf(el);if(known){post({type:"markClicked",id:known.id});return}
var id=doc+"-"+next++;fresh[id]=el;hover(el);post({type:"picked",id:id,pick:{selector:cut(selector(el),L.selector),html:cut(el.outerHTML,L.html),
text:cut((el.innerText||el.textContent||"").trim(),L.text),url:cut(here(),L.url),page:cut(page(),L.page),components:components(el),box:rect(el),styles:styles(el)}})}
function down(e){block(e);downX=e.clientX;downY=e.clientY}
function up(e){block(e);if(e.pointerType==="mouse"||e.isPrimary===false)return;if(Math.abs(e.clientX-downX)>10||Math.abs(e.clientY-downY)>10)return;tapAt=Date.now();pick(target(e))}
function click(e){block(e);if(Date.now()-tapAt<800)return;pick(target(e))}
function key(e){if(e.key==="Escape"){block(e);post({type:"escape"})}}
var blocked=["mousedown","mouseup","touchend","dblclick","contextmenu","submit"];
function start(){if(picking)return;picking=true;box=document.createElement("div");
box.style.cssText="position:fixed;pointer-events:none;z-index:2147483647;border:2px solid #c9922e;background:rgba(201,146,46,.15);border-radius:4px;display:none";
document.documentElement.appendChild(box);document.addEventListener("mousemove",move,true);document.addEventListener("click",click,true);document.addEventListener("keydown",key,true);
document.addEventListener("pointerdown",down,true);document.addEventListener("pointerup",up,true);
blocked.forEach(function(t){document.addEventListener(t,block,true)});document.documentElement.style.setProperty("cursor","crosshair","important")}
function stop(){if(!picking)return;picking=false;box&&box.remove();box=null;hovered=null;document.removeEventListener("mousemove",move,true);document.removeEventListener("click",click,true);
document.removeEventListener("keydown",key,true);document.removeEventListener("pointerdown",down,true);document.removeEventListener("pointerup",up,true);
blocked.forEach(function(t){document.removeEventListener(t,block,true)});document.documentElement.style.removeProperty("cursor")}
function find(m){if(m.el&&m.el.isConnected)return m.el;m.el=null;var now=Date.now();if(m.tried&&now-m.tried<500)return null;m.tried=now;
var found;try{found=document.querySelectorAll(m.selector)}catch(e){return null}
if(found.length!==1||own(found[0])||marks.some(function(o){return o!==m&&o.el===found[0]}))return null;m.el=found[0];return m.el}
function draw(){timer=0;if(!marks.length){layer&&layer.remove();layer=null;return}
if(!layer){layer=document.createElement("div");layer.style.cssText="position:fixed;inset:0;pointer-events:none;z-index:2147483646"}
if(!layer.isConnected)document.documentElement.appendChild(layer);
var at=page(),seen=null;marks.forEach(function(m){if(!m.node){m.node=document.createElement("div");m.node.style.cssText="position:fixed;border:2px dashed #c9922e;border-radius:4px;box-sizing:border-box";
var b=document.createElement("span");b.textContent=String(m.n);b.style.cssText="position:absolute;left:-2px;top:-20px;min-width:18px;height:18px;padding:0 5px;border-radius:9px;background:#c9922e;color:#fff;font:600 11px/18px system-ui,sans-serif;text-align:center;box-sizing:border-box";
m.node.appendChild(b);layer.appendChild(m.node)}var el=m.page===at?find(m):null;
if(!el){m.node.style.display="none";return}var r=el.getBoundingClientRect();var s=m.node.style;s.display="block";s.left=r.left+"px";s.top=r.top+"px";s.width=r.width+"px";s.height=r.height+"px";
m.node.firstChild.style.top=r.top<20?"2px":"-20px";if(m.id===focus)seen=rect(el)});
var now=JSON.stringify(seen);if(focus&&now!==last){last=now;post({type:"box",id:focus,box:seen})}timer=requestAnimationFrame(draw)}
// The panel's list is the authority: a pick it did not keep loses its element here.
function setMarks(list,f){marks.forEach(function(m){m.node&&m.node.remove()});var old=marks;marks=[];last="";focus=typeof f==="string"?f:null;
(Array.isArray(list)?list:[]).slice(0,100).forEach(function(m){if(!m||typeof m.selector!=="string")return;var id=String(m.id),was=null;
old.forEach(function(o){if(o.id===id)was=o.el});marks.push({id:id,n:+m.n||0,selector:m.selector,page:String(m.page),el:was||fresh[id]||null})});fresh={};
if(hovered)hover(hovered);if(!timer)draw()}
function combo(e){var c=e.code;if(!c)return"";return[e.ctrlKey||e.metaKey?"Mod":"",e.altKey?"Alt":"",e.shiftKey?"Shift":"",c].filter(Boolean).join("+")}
// A key pressed in this page never reaches the panel: its Design Mode key is passed on.
addEventListener("keydown",function(e){if(!designKey||e.repeat||combo(e)!==designKey)return;block(e);post({type:"toggle"})},true);
addEventListener("message",function(e){var d=e.data;if(e.origin!==parent||e.source!==window.parent||!d||d.source!=="olimp-panel")return;
if(d.type==="pick")d.on?start():stop();else if(d.type==="marks")setMarks(d.marks,d.focus);else if(d.type==="keys")designKey=typeof d.design==="string"?d.design:"";
else if(d.type==="go")history.go(d.delta);else if(d.type==="reload")location.reload()});
if(document.readyState==="loading")addEventListener("DOMContentLoaded",function(){report("load")});else report("load");
})();`;
}

const swap = (value: string, from: string, to: string) =>
    value.startsWith(from) ? to + value.slice(from.length) : value;

function handle(proxy: Proxy, req: IncomingMessage, res: ServerResponse) {
    if (!loopbackHost(req.headers.host)) {
        res.writeHead(403, { "content-type": "text/plain; charset=utf-8" });
        res.end("forbidden");
        return;
    }
    proxy.used = Date.now();
    const { target, origin, parent } = proxy;
    if (req.url?.split("?")[0] === AGENT_PATH) {
        res.writeHead(200, {
            "content-type": "text/javascript; charset=utf-8",
            "cache-control": "no-store",
        });
        res.end(agentScript(parent, target.origin, req.url.includes("down=1")));
        return;
    }
    const headers = {
        ...req.headers,
        host: target.host,
        origin: req.headers.origin && swap(req.headers.origin, origin, target.origin),
        referer: req.headers.referer && swap(req.headers.referer, origin, target.origin),
        // The page is rewritten to add the script, so it must come uncompressed.
        "accept-encoding": "identity",
    };
    for (const name of ["origin", "referer"] as const) if (!headers[name]) delete headers[name];
    const upstream = request(
        {
            host: target.hostname.replace(/^\[|\]$/g, ""),
            port: Number(target.port || 80),
            method: req.method,
            path: req.url,
            headers,
        },
        (answer) => {
            const out: OutgoingHttpHeaders = { ...answer.headers };
            allowFraming(out, parent);
            if (typeof out.location === "string")
                out.location = swap(out.location, target.origin, origin);
            const status = answer.statusCode ?? 502;
            const encoding = String(answer.headers["content-encoding"] ?? "identity");
            // A server that compresses anyway, or a HEAD, is passed through as it came.
            const page =
                /^text\/html\b/i.test(String(out["content-type"] ?? "")) &&
                /^identity$/i.test(encoding) &&
                req.method !== "HEAD";
            if (!page) {
                res.writeHead(status, out);
                answer.pipe(res);
                return;
            }
            const chunks: Buffer[] = [];
            let size = 0;
            let passing = false;
            answer.on("data", (chunk: Buffer) => {
                if (passing) return void res.write(chunk);
                chunks.push(chunk);
                size += chunk.length;
                if (size <= HTML_MAX) return;
                passing = true;
                res.writeHead(status, out);
                res.write(Buffer.concat(chunks));
                chunks.length = 0;
            });
            answer.on("end", () => {
                if (passing) return void res.end();
                const body = injectAgentBytes(Buffer.concat(chunks));
                delete out["content-length"];
                delete out["transfer-encoding"];
                res.writeHead(status, { ...out, "content-length": String(body.length) });
                res.end(body);
            });
            answer.on("error", () => res.destroy());
        },
    );
    upstream.on("error", () => {
        if (res.headersSent) return void res.destroy();
        // The panel says it in the person's language: the script tells it nothing answers.
        res.writeHead(502, {
            "content-type": "text/html; charset=utf-8",
            "cache-control": "no-store",
        });
        res.end(
            `<!doctype html><meta charset="utf-8"><script src="${AGENT_PATH}?down=1"></script>`,
        );
    });
    // A page left before it finished, or an event stream closed, ends the request upstream too.
    res.on("close", () => upstream.destroy());
    req.pipe(upstream);
}

// A dev server's hot reload is a WebSocket: spliced through byte for byte.
function upgrade(proxy: Proxy, req: IncomingMessage, socket: Socket, head: Buffer) {
    if (!loopbackHost(req.headers.host)) {
        socket.end("HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n");
        return;
    }
    const { target, origin } = proxy;
    proxy.sockets++;
    const upstream = connect({
        host: target.hostname.replace(/^\[|\]$/g, ""),
        port: Number(target.port || 80),
    });
    const lines = [`${req.method} ${req.url} HTTP/1.1`];
    for (let i = 0; i < req.rawHeaders.length; i += 2) {
        const name = req.rawHeaders[i] as string;
        const value = req.rawHeaders[i + 1] as string;
        const lower = name.toLowerCase();
        lines.push(
            `${name}: ${lower === "host" ? target.host : lower === "origin" ? swap(value, origin, target.origin) : value}`,
        );
    }
    upstream.write(`${lines.join("\r\n")}\r\n\r\n`);
    if (head.length) upstream.write(head);
    upstream.pipe(socket).pipe(upstream);
    let closed = false;
    const close = () => {
        if (closed) return;
        closed = true;
        proxy.sockets--;
        proxy.used = Date.now();
        upstream.destroy();
        socket.destroy();
    };
    for (const side of [upstream, socket]) {
        side.on("error", close);
        side.on("close", close);
    }
}

function closeProxy(key: string) {
    const proxy = proxies.get(key);
    if (!proxy) return;
    proxies.delete(key);
    proxy.server.closeAllConnections();
    proxy.server.close();
}

function sweep() {
    for (const [key, proxy] of proxies)
        if (!proxy.sockets && Date.now() - proxy.used > IDLE_MS) closeProxy(key);
    if (!proxies.size && sweeper) {
        clearInterval(sweeper);
        sweeper = null;
    }
}

// The proxy for an app, opened the first time it is asked for and kept while it is used. The
// origin keeps the host name typed: cookies go by host, not port, so the app keeps its session.
export async function openPreview(target: URL, parent: string): Promise<string> {
    const key = `${target.origin} ${parent}`;
    const known = proxies.get(key);
    if (known) {
        known.used = Date.now();
        return known.origin;
    }
    if (proxies.size >= PROXIES_MAX) {
        const oldest = [...proxies].sort((a, b) => a[1].used - b[1].used)[0];
        if (oldest) closeProxy(oldest[0]);
    }
    const server = createServer();
    await new Promise<void>((resolve, reject) => {
        server.once("error", reject);
        server.listen(0, "127.0.0.1", resolve);
    });
    const port = (server.address() as AddressInfo).port;
    const host = target.hostname === "127.0.0.1" ? "127.0.0.1" : "localhost";
    const proxy: Proxy = {
        server,
        origin: `http://${host}:${port}`,
        target,
        parent,
        used: Date.now(),
        sockets: 0,
    };
    server
        .on("upgrade", (incoming, socket, head) => upgrade(proxy, incoming, socket as Socket, head))
        .on("request", (incoming, reply) => handle(proxy, incoming, reply));
    proxies.set(key, proxy);
    sweeper ??= setInterval(sweep, 60_000);
    sweeper.unref();
    return proxy.origin;
}

export function closeAllPreviews(): void {
    for (const key of [...proxies.keys()]) closeProxy(key);
}

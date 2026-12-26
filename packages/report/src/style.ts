/**
 * The report's stylesheet. Colours are the AgentryPoint brand tokens; `--accent` is replaced by a brand
 * override. There is no script on the page, so everything that moves is CSS: a screenshot is enlarged
 * by a radio button and its label, and the strip of screenshots scrolls and snaps by itself.
 *
 * The dark colours apply on a screen only, so a printed report is always dark on white.
 */
export function stylesheet(accent: string): string {
  return `
:root{--paper:#FAF6F0;--surface:#FFFFFF;--sunk:#FCF9F5;--ink:#222B35;--muted:#5A6270;--line:#EAE1DA;
--midnight:#222B35;--cream:#FAF6F0;--accent:${accent};
--pass:#0F6A6F;--pass-bg:#DCF0EF;--warn:#855200;--warn-bg:#FFF0CC;--fail:#A3123A;--fail-bg:#FDE2E9;
--code-bg:#222B35;--code-ink:#FAF6F0;--shade:rgba(20,27,34,.9);
--display:"Space Grotesk Variable","Space Grotesk",Inter,ui-sans-serif,system-ui,-apple-system,"Segoe UI",sans-serif;
--sans:Inter,ui-sans-serif,system-ui,-apple-system,"Segoe UI",Roboto,"Helvetica Neue",Arial,sans-serif;
--mono:"JetBrains Mono",ui-monospace,"SF Mono","Cascadia Mono",Menlo,Consolas,"Liberation Mono",monospace}
@media screen and (prefers-color-scheme:dark){:root{--paper:#171E26;--surface:#222B35;--sunk:#1C242D;
--ink:#FAF6F0;--muted:#B7BFC9;--line:#3B4653;--pass:#6FD0CD;--pass-bg:#143F43;
--warn:#F2C879;--warn-bg:#40320F;--fail:#FF9DB4;--fail-bg:#4A1A2B;--code-bg:#10161C;--code-ink:#FAF6F0;
--shade:rgba(0,0,0,.92)}}
*{box-sizing:border-box}
html{-webkit-text-size-adjust:100%}
body{margin:0;background:var(--paper);color:var(--ink);font:16px/1.6 var(--sans);-webkit-font-smoothing:antialiased}
a{color:inherit;text-decoration-thickness:1px;text-underline-offset:3px}
a:hover{text-decoration-thickness:2px}
a:focus-visible,.dot:focus-visible{outline:2px solid var(--ink);outline-offset:2px;border-radius:4px}
.mono{font-family:var(--mono)}
.small{font-size:13px;line-height:1.5;color:var(--muted);overflow-wrap:anywhere}
.eyebrow{margin:0 0 6px;font-size:12px;font-weight:650;letter-spacing:.09em;text-transform:uppercase;color:var(--muted)}
header.top{background:var(--midnight);color:var(--cream);border-bottom:3px solid var(--accent)}
header.top .inner{max-width:1120px;margin:0 auto;padding:12px 24px;display:flex;align-items:center;gap:12px}
header.top svg,header.top img.logo{height:30px;width:auto;flex:none}
header.top.own{background:var(--cream);color:var(--midnight)}header.top.own .kind{color:#5A6270}
header.top.own .logo{height:34px}header.top .wordmark{height:20px;width:auto;flex:none;margin:5px 0 0 -4px}
header.top .brand{font-weight:700;font-size:16px;letter-spacing:.01em}
header.top .kind{margin-left:auto;color:#CFD5DC;font-size:13px;letter-spacing:.04em}
.page{position:relative;max-width:1120px;margin:0 auto;padding:44px 24px 80px}
.intro{margin:0 0 36px}
h1,h2,h3,.rate,.why .cause{font-family:var(--display)}
h1{font-size:30px;line-height:1.15;letter-spacing:-.015em;margin:0 0 10px;overflow-wrap:anywhere}
.goal{font-size:19px;line-height:1.45;margin:0 0 14px;max-width:62ch;overflow-wrap:anywhere}
.meta{display:flex;flex-wrap:wrap;gap:4px 28px;margin:0;font-size:14px;color:var(--muted)}
.meta div{display:flex;gap:8px;min-width:0}
.meta dt{font-weight:600}
.meta dd{margin:0;overflow-wrap:anywhere}
.agents{display:grid;grid-template-columns:repeat(auto-fit,minmax(240px,1fr));gap:12px;margin:0 0 32px}
.agents a{display:block;padding:14px 18px;border:1px solid var(--line);border-radius:12px;background:var(--surface);text-decoration:none}
.agents a:hover{border-color:var(--muted)}
.agents .name{display:block;font-size:13px;color:var(--muted);overflow-wrap:anywhere}
.agents .r{display:block;font-size:22px;line-height:1.3;font-weight:750;letter-spacing:-.02em}
.agent{background:var(--surface);border:1px solid var(--line);border-radius:16px;padding:36px;margin:0 0 40px}
.agent-head{display:grid;grid-template-columns:minmax(0,1fr) minmax(0,340px);gap:24px 48px;align-items:start}
.who{display:flex;flex-wrap:wrap;align-items:center;gap:8px 12px;margin:0 0 12px}
h2{font-size:17px;line-height:1.3;margin:0;font-weight:650}
.rate{font-size:clamp(40px,7.2vw,68px);line-height:1;font-weight:750;letter-spacing:-.035em;font-variant-numeric:tabular-nums;overflow-wrap:anywhere}
.rate small{display:block;font-size:14px;line-height:1.5;font-weight:400;letter-spacing:0;color:var(--muted);margin-top:14px;max-width:52ch}
.rate small .chip{margin-right:6px}
.facts{display:grid;grid-template-columns:max-content minmax(0,1fr);gap:6px 16px;margin:0;font-size:14px;padding-left:24px;border-left:1px solid var(--line)}
.facts dt{color:var(--muted)}
.facts dd{margin:0;overflow-wrap:anywhere}
.median{display:flex;flex-wrap:wrap;gap:6px 24px;align-items:baseline;margin:28px 0 0;padding-top:16px;border-top:1px solid var(--line)}
.effort{display:flex;flex-wrap:wrap;gap:6px 28px;font-size:14px;font-variant-numeric:tabular-nums}
.effort b{font-family:var(--mono);font-weight:700}
.chip{display:inline-block;padding:2px 10px;border-radius:999px;font-size:12.5px;font-weight:650;line-height:1.6;white-space:nowrap}
.chip.pass,.dot.pass{color:var(--pass);background:var(--pass-bg)}
.chip.warn,.dot.warn{color:var(--warn);background:var(--warn-bg)}
.chip.fail,.dot.fail{color:var(--fail);background:var(--fail-bg)}
.why{display:grid;grid-template-columns:minmax(0,1fr) minmax(0,44%);gap:28px 40px;align-items:start;margin:32px 0 0;padding:28px;border:1px solid var(--line);border-radius:12px;background:var(--sunk)}
.why .eyebrow{color:var(--fail)}
.why .cause{font-size:26px;line-height:1.2;letter-spacing:-.02em;margin:0 0 8px;overflow-wrap:anywhere}
.why .reason{font-size:17px;line-height:1.5;margin:0;max-width:56ch}
.why h4{margin:24px 0 6px;font-size:12px;font-weight:650;letter-spacing:.09em;text-transform:uppercase;color:var(--muted)}
.why p{margin:4px 0;overflow-wrap:anywhere}
.why figure{margin:0}
.why figcaption{font-size:13px;line-height:1.5;color:var(--muted);margin-top:8px}
.why figure .shot img{display:block;width:auto;max-width:100%;height:auto;max-height:560px;border:1px solid var(--line);border-radius:8px}
.fix .title{font-size:17px;font-weight:650}
.fix p{margin:4px 0;overflow-wrap:anywhere}
.handover{margin:0;max-width:64ch}
.handover dt{margin:12px 0 2px;font-size:13px;font-weight:650;color:var(--muted)}
.handover dt:first-child{margin-top:0}
.handover dd{margin:0;overflow-wrap:anywhere}
.handover ul.plain{margin:0}
.handover ul.plain li{margin:4px 0}
.paste{margin:14px 0 0}
.paste summary{cursor:pointer;font-size:14px;font-weight:650;text-decoration:underline;text-decoration-thickness:1px;text-underline-offset:3px}
.paste pre.text{background:var(--sunk);color:var(--ink);border:1px solid var(--line)}
.paste summary:focus-visible{outline:2px solid var(--ink);outline-offset:2px;border-radius:4px}
pre{background:var(--code-bg);color:var(--code-ink);padding:14px 16px;border-radius:8px;overflow:auto;font:13px/1.55 var(--mono);margin:10px 0;white-space:pre-wrap;overflow-wrap:anywhere;tab-size:2}
.alert{border-radius:8px;padding:10px 14px;margin:14px 0 0;font-weight:650;color:var(--fail);background:var(--fail-bg);border:1px solid var(--fail)}
.note{border-radius:8px;padding:10px 14px;margin:12px 0;color:var(--warn);background:var(--warn-bg);overflow-wrap:anywhere}
.runs-head{display:flex;flex-wrap:wrap;align-items:center;gap:10px 16px;margin:40px 0 0}
.runs-head h3{margin:0;font-size:20px;letter-spacing:-.01em}
.dots{display:flex;flex-wrap:wrap;gap:6px}
.dot{display:inline-flex;align-items:center;justify-content:center;min-width:28px;height:28px;padding:0 8px;border-radius:999px;font:600 13px/1 var(--mono);text-decoration:none}
.run{border-top:1px solid var(--line);margin-top:24px;padding-top:24px}
.run-head{display:flex;flex-wrap:wrap;gap:8px 12px;align-items:center}
.run-head .num{font-size:17px;font-weight:700}
.run-head .id{margin-left:auto;font-family:var(--mono);font-size:12px;color:var(--muted);overflow-wrap:anywhere}
.run h3{margin:26px 0 8px;font-size:12px;font-weight:650;letter-spacing:.09em;text-transform:uppercase;color:var(--muted)}
.run p{margin:6px 0;overflow-wrap:anywhere}
.compare{display:grid;grid-template-columns:1fr 1fr;gap:12px;margin:16px 0 0}
.box{border:1px solid var(--line);border-radius:10px;padding:12px 14px;background:var(--sunk)}
.box h4{margin:0 0 4px;font-size:12px;font-weight:650;letter-spacing:.09em;text-transform:uppercase;color:var(--muted)}
.box p{margin:0;overflow-wrap:anywhere}
.film{display:flex;gap:12px;margin:0 -4px;padding:4px 4px 14px;list-style:none;overflow-x:auto;scroll-snap-type:x proximity;scrollbar-width:thin}
.frame{flex:0 0 220px;min-width:0;scroll-snap-align:start}
.zoomable{display:block;position:relative}
.frame .shot{display:block;aspect-ratio:16/10;overflow:hidden;background:var(--sunk);border:1px solid var(--line);border-radius:8px}
.frame .shot img{display:block;width:100%;height:100%;object-fit:cover;object-position:top left}
.film.phone .frame{flex-basis:124px}
.film.phone .shot{aspect-ratio:390/844}
.frame.fail .shot{border-color:var(--fail);box-shadow:0 0 0 1px var(--fail)}
.frame.warn .shot{border-color:var(--warn);box-shadow:0 0 0 1px var(--warn)}
.cap{display:flex;gap:8px;align-items:baseline;margin-top:6px;font-size:13px;line-height:1.4;color:var(--muted)}
.cap b{font-family:var(--mono);color:var(--ink)}
.cap span{min-width:0;overflow:hidden;white-space:nowrap;text-overflow:ellipsis}
.zoom{position:absolute;top:0;left:0;width:1px;height:1px;margin:0;opacity:0;pointer-events:none}
.shot{cursor:zoom-in}
.zoom:focus-visible+.shot{outline:2px solid var(--ink);outline-offset:2px}
.shade{display:none}
.zoom:checked+.shot{cursor:default}
.zoom:checked+.shot img{position:fixed;z-index:40;top:50%;left:50%;transform:translate(-50%,-50%);width:auto;height:auto;max-width:94vw;max-height:88vh;object-fit:contain;border:0;border-radius:8px;box-shadow:0 0 0 100vmax var(--shade)}
.zoom:checked~.shade{display:block;position:fixed;z-index:41;inset:0;cursor:zoom-out}
.shade span{position:fixed;top:14px;right:18px;padding:6px 14px;border-radius:999px;background:var(--cream);color:var(--midnight);font-size:13px;font-weight:650}
.steps{list-style:none;margin:0;padding:0;border-top:1px solid var(--line)}
.steps li{display:grid;grid-template-columns:2.2em minmax(0,1fr) auto;gap:2px 12px;align-items:baseline;padding:9px 0;border-bottom:1px solid var(--line);break-inside:avoid}
.steps .n{font-family:var(--mono);font-weight:700;color:var(--muted);text-align:right}
.steps .what{overflow-wrap:anywhere}
.steps .end{display:flex;gap:10px;align-items:center;white-space:nowrap;font-size:13px;color:var(--muted)}
.steps .small{grid-column:2/-1}
.see label{cursor:zoom-in;text-decoration:underline;text-decoration-thickness:1px;text-underline-offset:3px}
ul.plain{list-style:none;margin:0;padding:0}
ul.plain li{margin:8px 0;overflow-wrap:anywhere}
.note ul.plain li{margin:2px 0}
table.basket{width:100%;max-width:680px;border-collapse:collapse;font-size:14px}
table.basket th,table.basket td{padding:6px 16px 6px 0;border-bottom:1px solid var(--line);text-align:left;vertical-align:top;overflow-wrap:anywhere}
table.basket th{font-weight:600;color:var(--muted)}
table.basket .num{padding-right:0;text-align:right;font-variant-numeric:tabular-nums;white-space:nowrap}
.shots{display:flex;flex-wrap:wrap;gap:12px}
.shots .zoomable{flex:0 0 220px}
.shots .shot{display:block}
.shots img{display:block;width:100%;height:auto;border:1px solid var(--line);border-radius:8px}
video{display:block;max-width:100%;border-radius:8px;background:#000}
footer{margin-top:40px;padding-top:16px;border-top:1px solid var(--line);max-width:88ch;color:var(--muted);font-size:13px;line-height:1.55}
@media (max-width:800px){
.page{padding:28px 16px 56px}h1{font-size:24px}.goal{font-size:17px}
.agent{padding:20px;border-radius:12px}.agent-head{grid-template-columns:minmax(0,1fr)}
.facts{padding:16px 0 0;border-left:0;border-top:1px solid var(--line)}
.why{grid-template-columns:minmax(0,1fr);padding:20px}.why .cause{font-size:22px}
.compare{grid-template-columns:1fr}header.top .kind{display:none}.run-head .id{margin-left:0}
.frame{flex-basis:180px}.film.phone .frame{flex-basis:110px}}
@media print{
body{background:#fff;font-size:10.5pt}
header.top{background:#fff;color:#000;border-bottom:2px solid var(--accent)}header.top .kind{color:#444}
.page{max-width:none;padding:16pt 0 0}
.agent{border:0;border-radius:0;padding:0;break-inside:auto}
.agents a,.box,.why{background:#fff}
.why{break-inside:avoid}.run{break-inside:auto}
.run-head,.compare,.frame,ul.plain li{break-inside:avoid}
.film{flex-wrap:wrap;overflow:visible;margin:0;padding:0 0 8pt}.frame{flex-basis:150px}.film.phone .frame{flex-basis:90px}
.zoom,.shade,.see,.dots{display:none}
.zoom:checked+.shot img{position:static;transform:none;width:100%;height:100%;max-width:none;max-height:none;object-fit:cover;box-shadow:none}
.why figure .zoom:checked+.shot img{height:auto}
.chip,.dot{border:1px solid currentColor;background:none}
pre{background:#fff;color:#000;border:1px solid #999}
a{text-decoration:none}}
`;
}

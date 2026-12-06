/** The report's stylesheet. Colours are the AgentryPoint brand tokens; `--accent` is replaced by a brand override. */
export function stylesheet(accent: string): string {
  return `
:root{--deep:#092B24;--forest:#0B2E26;--emerald:#176B5B;--gold:#A8792F;--ivory:#F8F6F0;--stone:#E5E7EB;
--ink:#17251F;--muted:#64746D;--border:#D6DED9;--accent:${accent};
--pass:#176B5B;--pass-bg:#DDF5E9;--warn:#9A5B13;--warn-bg:#FFF2D6;--fail:#B42318;--fail-bg:#FEE4E2;--info:#245B8F;--info-bg:#E7F1FB;
--sans:Inter,system-ui,sans-serif;--mono:"JetBrains Mono",ui-monospace,monospace}
*{box-sizing:border-box}
html{-webkit-text-size-adjust:100%}
body{margin:0;background:var(--ivory);color:var(--ink);font:16px/1.55 var(--sans)}
.page{max-width:1080px;margin:0 auto;padding:24px 16px 64px}
.mono{font-family:var(--mono)}
header.top{background:var(--forest);color:var(--ivory);border-bottom:4px solid var(--accent)}
header.top .inner{max-width:1080px;margin:0 auto;padding:16px;display:flex;align-items:center;gap:12px}
header.top svg,header.top img.logo{height:36px;width:auto;flex:none}
header.top .brand{font-weight:700;font-size:18px;letter-spacing:.01em}
header.top .kind{margin-left:auto;color:#cfd9d4;font-size:14px}
h1{font-size:28px;line-height:1.2;margin:24px 0 8px;overflow-wrap:anywhere}
h2{font-size:20px;line-height:1.3;margin:0 0 4px}
h3{font-size:16px;margin:20px 0 8px}
.meta{display:grid;grid-template-columns:max-content 1fr;gap:4px 16px;margin:0 0 24px;color:var(--muted)}
.meta dt{font-weight:600;color:var(--ink)}
.meta dd{margin:0;overflow-wrap:anywhere}
.agent{background:#fff;border:1px solid var(--border);border-radius:12px;padding:20px;margin:0 0 32px}
.agent-head{display:flex;flex-wrap:wrap;gap:16px 32px;align-items:flex-start;justify-content:space-between;
border-bottom:1px solid var(--border);padding-bottom:16px;margin-bottom:8px}
.rate{font-family:var(--mono);font-size:44px;line-height:1.1;font-weight:700;color:var(--deep)}
.rate small{display:block;font-family:var(--sans);font-size:13px;font-weight:500;color:var(--muted);margin-top:4px}
.facts{display:grid;grid-template-columns:max-content 1fr;gap:2px 14px;margin:0;font-size:14px}
.facts dt{color:var(--muted)}
.facts dd{margin:0;overflow-wrap:anywhere}
.run{border-top:1px solid var(--border);padding:16px 0}
.run:first-of-type{border-top:0}
.run-head{display:flex;flex-wrap:wrap;gap:8px 12px;align-items:center}
.run-head .id{font-family:var(--mono);font-size:13px;color:var(--muted);overflow-wrap:anywhere}
.chip{display:inline-block;padding:2px 10px;border-radius:999px;font-size:13px;font-weight:600;line-height:1.6}
.chip.pass{color:var(--pass);background:var(--pass-bg)}
.chip.warn{color:var(--warn);background:var(--warn-bg)}
.chip.fail{color:var(--fail);background:var(--fail-bg)}
.chip.info{color:var(--info);background:var(--info-bg)}
.compare{display:grid;grid-template-columns:1fr 1fr;gap:12px;margin:12px 0}
.box{border:1px solid var(--border);border-radius:8px;padding:10px 12px;background:var(--ivory)}
.box h4{margin:0 0 4px;font-size:12px;letter-spacing:.06em;text-transform:uppercase;color:var(--muted)}
.box p{margin:0;overflow-wrap:anywhere}
.alert{border-radius:8px;padding:10px 12px;margin:12px 0;font-weight:600;color:var(--fail);background:var(--fail-bg);border:1px solid var(--fail)}
.note{border-radius:8px;padding:10px 12px;margin:12px 0;color:var(--warn);background:var(--warn-bg)}
ul.plain,ol.plain{margin:4px 0;padding-left:20px}
ul.plain li,ol.plain li{margin:2px 0;overflow-wrap:anywhere}
.fix{border-left:4px solid var(--gold);background:var(--ivory);padding:10px 14px;border-radius:0 8px 8px 0;margin:12px 0}
.fix p{margin:4px 0;overflow-wrap:anywhere}
pre{background:var(--deep);color:var(--ivory);padding:12px;border-radius:8px;overflow:auto;font:13px/1.5 var(--mono);margin:8px 0;white-space:pre-wrap;overflow-wrap:anywhere}
.effort{display:flex;flex-wrap:wrap;gap:6px 24px;margin:8px 0;font-family:var(--mono);font-size:14px}
.effort span b{font-weight:700}
.steps{list-style:none;margin:8px 0;padding:0}
.steps li{border:1px solid var(--border);border-radius:8px;padding:8px 10px;margin:6px 0;background:#fff;break-inside:avoid}
.steps .line{display:flex;flex-wrap:wrap;gap:4px 10px;align-items:baseline}
.steps .n{font-family:var(--mono);font-weight:700;color:var(--muted)}
.small{font-size:13px;color:var(--muted);overflow-wrap:anywhere}
.steps img,.shots img{display:block;max-width:100%;height:auto;max-height:260px;border:1px solid var(--border);border-radius:6px;margin-top:6px}
.shots{display:flex;flex-wrap:wrap;gap:8px}
video{max-width:100%}
footer{margin-top:32px;color:var(--muted);font-size:13px}
@media (max-width:640px){
h1{font-size:22px}.page{padding:16px 12px 48px}.agent{padding:14px}.rate{font-size:34px}
.compare{grid-template-columns:1fr}header.top .kind{display:none}
.meta,.facts{grid-template-columns:1fr}.meta dt,.facts dt{margin-top:6px}}
@media print{
body{background:#fff;font-size:11pt}header.top{background:#fff;color:var(--ink);border-bottom:2px solid var(--accent)}
header.top .kind{color:var(--muted)}.agent{break-inside:auto;border-color:#999}.run{break-inside:avoid}
pre{background:#fff;color:#000;border:1px solid #999}.steps img,.shots img{max-height:180px}}
`;
}

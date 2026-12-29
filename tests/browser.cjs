// Browser smoke tests run against the fully self-contained release file, offline.
const {chromium} = require('playwright-core');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const {pathToFileURL} = require('node:url');
const path = require('node:path');
const {gzipSync} = require('node:zlib');
(async () => {
  const browser = await chromium.launch({channel:'chrome', headless:true});
  try {
    const page = await browser.newPage({viewport:{width:1360,height:940},locale:'en-US',offline:true});
    const errors = [], network = [];
    page.on('pageerror',e=>errors.push(e.message));
    page.on('request',r=>{if (/^https?:/.test(r.url())) network.push(r.url())});
    const css = sel=>page.locator(sel);
    const text = sel=>css(sel).innerText({timeout:4000});
    const url = pathToFileURL(path.resolve('docs/index.html')).href;
    await page.goto(url+'?lang=en');
    assert.deepEqual(errors,[]);
    assert.equal(await text('#metric b'),'18');
    assert.match(await text('#metric'),/of 36 responses/);
    assert.equal(await text('#total'),'900,360');
    assert.equal(await text('#groups .group:first-child p:first-of-type').then(t=>t.includes('10/11')),true);
    await page.screenshot({path:'WaitTax.png',fullPage:true});
    await css('#gap').selectOption('5');
    assert.equal(await text('#metric b'),'0');
    await css('#claude').click();
    assert.equal(await text('#metric b'),'103');
    const fixture = fs.readFileSync('examples/codex.jsonl','utf8');
    const input = fixture.replaceAll('in_progress','SYNTHETIC_PRIVATE_REPLY');
    await css('#reset').click();
    for (const zipped of [false,true]) {
      await css('#file').setInputFiles({name:zipped?'private.jsonl.gz':'private.jsonl',
        mimeType:'application/octet-stream',buffer:zipped?gzipSync(input):Buffer.from(input)});
      await css('#local[aria-pressed=true]').waitFor({timeout:5000});
      assert.equal(await text('#metric b'),'18');
      assert.doesNotMatch(await text('body'),/SYNTHETIC_PRIVATE_REPLY|private.jsonl/);
      const [dl]=await Promise.all([page.waitForEvent('download',{timeout:5000}),css('#save').click()]);
      const md=fs.readFileSync(await dl.path(),'utf8');
      assert.match(md,/900360/);
      assert.doesNotMatch(md,/SYNTHETIC_PRIVATE_REPLY|private.jsonl|gh run view 42/);
      await css('#reset').click();
      assert.ok(await css('#local').isHidden());
    }
    assert.equal(await css('#file').getAttribute('accept'),'.jsonl,.ndjson,.gz');
    const selectLog = (name,contents) => css('#file').setInputFiles({
      name, mimeType:'application/octet-stream',buffer:Buffer.from(contents)
    });
    await selectLog('private.jsonl',input);
    await css('#local[aria-pressed=true]').waitFor({timeout:5000});
    await selectLog('broken.jsonl','{}');
    await css('#error').waitFor({timeout:5000});
    assert.match(await text('#error'),/previous results/);
    assert.ok(await css('#save').isDisabled());
    assert.ok(await css('#copy').isDisabled());
    await css('#language').click();
    assert.match(await text('#error'),/上次结果/);
    await css('#min').selectOption('5');
    assert.ok(await css('#save').isDisabled());
    assert.ok(await css('#copy').isDisabled());
    await css('#local').click();
    assert.ok(await css('#error').isHidden());
    assert.ok(await css('#save').isEnabled());
    assert.ok(await css('#copy').isEnabled());
    await selectLog('private.zst','');
    assert.match(await text('#error'),/Zstandard 压缩日志/);
    assert.ok(await css('#save').isDisabled());
    assert.ok(await css('#copy').isDisabled());
    await selectLog('another.ndjson',fs.readFileSync('examples/claude.jsonl'));
    await css('#save:enabled').waitFor({timeout:5000});
    assert.ok(await css('#error').isHidden());
    assert.ok(await css('#copy').isEnabled());
    assert.equal(await text('#metric b'),'103');
    await page.setViewportSize({width:375,height:812});
    await page.goto(url+'?lang=zh&case=clock');
    assert.equal(await text('#metric b'),'103');
    assert.match(await text('#pick'),/打开/);
    assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth));
    await page.screenshot({path:'WaitTax-mobile.png',fullPage:true});
    await css('#language').click();
    assert.match(await text('#pick'),/Open/);
    assert.deepEqual(errors,[]);
    assert.deepEqual(network,[]);
    console.log('Offline Chrome passed: two demos, min gap, JSONL, gzip, redacted downloads, failed import recovery, reset, 375px and language change.');
    const live = await browser.newPage({locale:'en-US'});
    const res = await live.goto('https://stooooooop.github.io/waittax/?lang=zh&case=clock');
    assert.equal(res.status(),200);
    assert.equal(await live.locator('#metric b').innerText({timeout:5000}),'103');
    await live.locator('#codex').click();
    assert.equal(await live.locator('#total').innerText(),'900,360');
    console.log('GitHub Pages returned 200. Verified both interactive examples.');
  } finally { await browser.close(); }
})().catch(e=>{console.error(e);process.exitCode=1});

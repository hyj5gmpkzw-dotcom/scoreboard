// One-time ToChat login for the robot's own browser profile (16.12, new robot computer)
import { chromium } from 'playwright-core';
const dir = process.env.TOCHAT_PROFILE || 'C:\\BambiRobot\\tochat-profile';
const ctx = await chromium.launchPersistentContext(dir, { headless: false, channel: 'msedge', locale: 'he-IL', viewport: null });
const p = ctx.pages()[0] || await ctx.newPage();
await p.goto('https://app.tochat.co.il/');
console.log('Log in to ToChat in the window, then close the window.');
await new Promise(r => ctx.on('close', r));
console.log('Saved. Done.');

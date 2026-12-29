import { actions, categories, headers, tools } from "./insights.js";

function escape(value) {
  return value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;");
}

export function page(content, status = 200) {
  return new Response(`<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Developer · MapleLounge</title><link rel="stylesheet" href="/dev.css"></head>
<body><main><header><a href="/">MapleLounge</a><span>Developer</span></header>${content}</main></body></html>`,
    { status, headers: { ...headers, "Content-Type": "text/html; charset=utf-8" } });
}

export function login(message, status) {
  return page(`<form class="login panel" method="post" action="/dev">
    <h1>Developer sign in</h1><label for="password">Password</label>
    <input id="password" type="password" name="password" autocomplete="current-password" required>
    ${message ? `<strong role="alert">${escape(message)}</strong>` : ""}
    <button>Sign in</button></form>`, status);
}

const number = n => n.toLocaleString("en-US");
function chart(series) {
  const max = Math.max(1, ...series.map(d => d.load));
  return `<div class="chart" aria-hidden="true">${series.map(({ date, load, browser }, i) => {
    const text = `${date} · ${number(load)} page loads · ${number(browser)} browsers`;
    const label = series.length === 7 || i % 7 === 0 && i < 28 || i === series.length - 1;
    return `<div title="${text}">
      <svg viewBox="0 0 20 100" preserveAspectRatio="none" aria-hidden="true">
        <rect x="0" width="20" y="${100 - 100 * load / max}" height="${100 * load / max}" rx="1.5"/>
      </svg><small>${label ? date.slice(5).replace("-", "/") : ""}</small><span>${text}</span></div>`;
  }).join("")}</div>
  <details><summary>Daily breakdown</summary><table><thead><tr><th>Date (UTC)</th><th>Loads</th><th>Browsers</th></tr></thead>
  <tbody>${series.map(d => `<tr><th scope="row">${d.date}</th><td>${number(d.load)}</td><td>${number(d.browser)}</td></tr>`).join("")}</tbody></table></details>`;
}

export function dashboard({ today, days, resolved, before, stats, counts, messages }) {
  const series = Array.from({ length: days }, (_, i) => {
    const date = new Date(Date.parse(today) - (days - i - 1) * 86400000).toISOString().slice(0, 10);
    const daily = stats.filter(row => row.day === date);
    return { date, load: daily.find(row => row.event === "load")?.total || 0,
      browser: daily.find(row => row.event === "browser")?.total || 0 };
  });
  const sum = key => stats.filter(row => row.event === key).reduce((n, row) => n + row.total, 0);
  const count = status => counts.find(row => row.resolved === status)?.total || 0;
  const link = (period, box) => `/dev?days=${period}&amp;box=${box ? "resolved" : "open"}`;
  const current = link(days, resolved);
  const tabs = (items, selected, title) => `<nav aria-label="${title}">${items.map(([id, label, href]) =>
    `<a href="${href}" ${id === selected ? 'aria-current="page"' : ""}>${label}</a>`).join("")}</nav>`;
  const rows = items => Object.entries(items).map(([key, title]) =>
    `<div class="row"><span>${escape(title)}</span><b>${number(sum(key))}</b></div>`).join("");
  return `<div class="line"><h1>Site activity</h1>
    <form method="post"><button name="logout">Sign out</button></form></div>
    <div class="line"><p>${series[0].date} – ${today} · UTC</p>
    ${tabs([7, 30].map(n => [n, n + " days", link(n, resolved)]), days, "Reporting period")}</div>
    <div class="metrics">
      <section class="panel"><h2>Page loads</h2><strong>${number(sum("load"))}</strong>${chart(series)}</section>
      <section class="panel"><h2>Browsers today</h2><strong>${number(series.at(-1).browser)}</strong>
      <p>Estimated from the first page load per browser each UTC day. Clearing site data can count a browser again.</p></section>
    </div>
    <div class="metrics"><section class="panel"><h2>Tool opens</h2>${rows(tools)}</section>
    <section class="panel"><h2>Web actions</h2>${rows(actions)}</section></div>
    <p>Browser reports only. Includes the starting tab and subsequent tool switches. Discord-only activity is excluded.</p>
    <div class="line" id="inbox"><h2>Feedback</h2>
    ${tabs([0, 1].map(i => [i, (i ? "Resolved" : "Open") + " · " + count(i), link(days, i) + "#inbox"]), resolved, "Inbox status")}</div>
    <div class="line"><p>Last 90 days · UTC</p>${before ? `<a href="${current}#inbox">Newest first</a>` : ""}</div>
    ${messages.slice(0, 20).map(row => `<article class="panel">
      <div class="line"><div><b>${categories[row.category]}</b> · ${escape(tools[row.tool] || "General")}</div>
      <time datetime="${new Date(row.created * 1000).toISOString()}">${new Date(row.created * 1000).toISOString().slice(0, 16).replace("T", " ")}</time></div>
      <div class="message" dir="auto">${escape(row.message)}</div>
      <form method="post" action="${current}${before ? `&amp;before=${before}` : ""}"><input type="hidden" name="id" value="${row.id}">
        <button name="status" value="${1 - resolved}">${resolved ? "Reopen" : "Resolve"}</button>
        <details><summary>Delete</summary>
        <input type="hidden" name="created" value="${row.created}">
        <button name="delete" value="permanent">Permanently delete this report</button></details></form>
    </article>`).join("") || '<p class="panel">No messages here.</p>'}
    ${messages.length > 20 ? `<a href="${current}&amp;before=${messages[19].id}#inbox">Older messages →</a>` : ""}`;
}

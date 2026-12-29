const dialog = document.getElementById("feedbackModal");
const form = document.getElementById("feedbackForm");
const status = document.getElementById("feedbackStatus");
const submit = form.querySelector("button");
const message = form.elements.message;
const done = document.getElementById("feedbackDone");
document.getElementById("feedbackAnother").addEventListener("click", () => {
  done.hidden = true;
  form.hidden = false;
  status.textContent = "";
  form.elements.tool.value = document.body.dataset.tab;
  message.focus();
});

for (const button of document.querySelectorAll('[aria-controls="feedbackModal"]')) {
  button.addEventListener("click", () => {
    if (!message.value && !submit.disabled) {
      form.elements.tool.value = document.body.dataset.tab;
      status.textContent = "";
      done.hidden = true;
      form.hidden = false;
    }
    dialog.showModal();
    if (!submit.disabled) message.focus();
  });
}

message.addEventListener("input", () => message.setCustomValidity(""));
form.addEventListener("submit", async event => {
  event.preventDefault();
  if (submit.disabled) return;
  if (!message.value.trim()) {
    message.setCustomValidity("Please enter a message.");
    message.reportValidity();
    return;
  }
  const body = JSON.stringify(Object.fromEntries(new FormData(form)));
  for (const field of form.elements) field.disabled = true;
  form.setAttribute("aria-busy", "true");
  status.textContent = "Sending…";
  try {
    const response = await fetch("/api/feedback", {
      method: "POST", body, credentials: "omit", headers: { "Content-Type": "application/json" },
      signal: AbortSignal.timeout(15000),
    });
    if (response.status === 429) {
      status.textContent = "Too many reports. Please try again in 10 minutes.";
    } else if (response.status === 201) {
      form.reset();
      form.hidden = true;
      status.textContent = "Thanks! Your feedback was sent to the developer.";
      done.hidden = false;
      if (dialog.open) done.querySelector("button").focus();
    } else {
      status.textContent = "Couldn’t send feedback. Please try again later.";
    }
  } catch {
    status.textContent = "Couldn’t confirm delivery. Check your connection and try again.";
  } finally {
    form.removeAttribute("aria-busy");
    for (const field of form.elements) field.disabled = false;
    if (dialog.open && !form.hidden) message.focus();
  }
});

// Only fixed event names cross the network. A usage failure must never block the tools.
if (document.prerendering) document.addEventListener("prerenderingchange", startCounting, { once: true });
else startCounting();

function startCounting() {
  if (navigator.globalPrivacyControl || navigator.doNotTrack === "1") return;
  function count(event) {
    return fetch("/api/usage", { method: "POST", body: event, credentials: "omit", keepalive: true }).catch(() => {});
  }
  async function countBrowser() {
    const today = new Date().toISOString().slice(0, 10);
    try {
      if (localStorage.getItem("ml_usage_day") === today) return;
      if ((await count("browser"))?.status === 204) localStorage.setItem("ml_usage_day", today);
    } catch { /* No browser estimate when local storage is unavailable. */ }
  }
  count("load");
  if (navigator.locks) navigator.locks.request("ml_usage_day", countBrowser).catch(countBrowser);
  else countBrowser();
  let tool = document.body.dataset.tab;
  count(tool);
  document.addEventListener("toolchange", () => {
    if (tool === document.body.dataset.tab) return;
    tool = document.body.dataset.tab;
    count(tool);
  });
  for (const action of ["create", "join", "cover", "buddy", "scan", "image", "reply"]) {
    window.addEventListener("ml:" + action, () => count(action));
  }
}

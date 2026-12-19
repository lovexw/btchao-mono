/* ---------------- item 52: an alert's Telegram message (pure) ----------------
   The browser's alert delivery (js/alerts.js) sends the firings of one evaluation as ONE message
   through the local server's POST /api/keys/telegram/send, which adds the bot token and chat id
   from the key store (the page never has them). The words are the background checker's
   (scripts/chartdesk_alert_check.py line_of), so a firing reads the same whichever side sent it:
     🔔 BTC-USD crossed above 60,600.00 (60,715.63) · 8:01 AM — take profit
   one line per firing. TG_TEXT_MAX is the server's SEND_TEXT_MAX (server/keys.py). */
export const TG_TEXT_MAX = 3500;
export const TG_ROUTE = "/api/keys/telegram/send";
const BELL = "\u{1F514}";

/** One line per entry ({text, at, note}); `timeWords(at)` is the time as the toast says it. */
export function telegramText(entries, timeWords){
  const lines = (Array.isArray(entries) ? entries : []).filter(e => e && typeof e.text === "string" && e.text)
    .map(e => {
      const note = typeof e.note === "string" ? e.note.replace(/\s*\n\s*/g, " ").trim() : "";
      return `${BELL} ${e.text} · ${timeWords(e.at)}${note ? ` — ${note}` : ""}`;
    });
  const text = lines.join("\n");
  return text.length > TG_TEXT_MAX ? text.slice(0, TG_TEXT_MAX - 1) + "…" : text;
}

/** What Settings > Alerts says under "Also send to Telegram", from GET /api/keys's telegram entry
    (null: not known yet or no data folder). */
export function telegramHint(provider){
  if(!provider) return "Each alert this tab fires, to your own Telegram chat. Set the bot in Settings > Keys & connections first";
  if(!provider.configured) return "Set your Telegram bot and chat id in Settings > Keys & connections first";
  if(provider.status === "error") return "Telegram is set but its last test failed (Settings > Keys & connections)";
  return "Each alert, to your own Telegram chat through the bot set in Keys & connections (sent from this computer)";
}

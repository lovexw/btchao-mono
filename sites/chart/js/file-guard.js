/* Classic (non-module) script: ES modules cannot load from file:// in Chromium, so when the
   page is opened as a file, say so plainly instead of showing an empty, dead app. */
(function(){
  /* same rule as js/boot-gate.js canRunApp(): main.js does not boot unless this returns here */
  if(location.protocol === "http:" || location.protocol === "https:") return;
  var box = document.createElement("div");
  box.id = "fileNotice";
  box.setAttribute("role", "alert");
  /* the same guidance as offline.html (item 53), the page shown when the server is not running */
  box.innerHTML = "<b>ChartDesk needs its local server.</b>" +
    "<span>This page was opened as a file, and the app cannot run that way. " +
    "Open ChartDesk from its desktop shortcut, or start it from the ChartDesk folder: " +
    "double-click <code>Start ChartDesk (Windows).vbs</code> (it starts the server and opens the app), " +
    "or run <code>python start-server.py</code> there and open <code>http://127.0.0.1:8086/</code>.</span>";
  document.body.appendChild(box);
})();

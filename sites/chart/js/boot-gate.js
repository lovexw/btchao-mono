/* Pure boot gate. file:// mode was dropped (see the build log's standing decisions): the app
   only runs when served over http(s) by start-server.py. main.js checks this before it wires
   anything, starts timers or fetches data, so a browser that does load modules from file://
   cannot boot a hidden app behind the file:// notice. */
export const canRunApp = protocol => protocol === "http:" || protocol === "https:";

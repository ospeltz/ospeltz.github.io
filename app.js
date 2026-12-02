
"use strict";
// sets up shorthand functions for querying html doc
const $ = (s) => document.querySelector(s);

// shorthand function for creating html attributes
// tag = html tag type, attributes as dict to add to tag, any additional args are children of the element
const el = (tag, attrs = {}, ...kids) => {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (k === "class") e.className = v;
    else if (k.startsWith("on")) e.addEventListener(k.slice(2), v);
    else if (k === "value" || k === "disabled") e[k] = v;
    else if (k === "checked") e.checked = v;
    else e.setAttribute(k, v)
  }
  e.append(...kids.flat().filter(c => c != null && c !== false)); return e
};

// helper function to reload the screen when switching tabs 
// .filter(Boolean) is shorthand for removing any 'falsy' values from array
const mount = (...n) => $("#view").replaceChildren(...n.flat().filter(Boolean));

// function to create a unique id for elements or for database stuff
const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 6);

// function to create popup 'toast' messages
let tt;
const toast = (msg) => {
  const t = $("#toast");
  t.textContent = msg;
  t.classList.add("on");
  clearTimeout(tt);
  tt = setTimeout(() => t.classList.remove("on"), 2600)
};

/* ---------- storage (IndexedDB) ---------- */
let localDb;
// open database function returns a promise that accepts two arguments
// the ok() function is called if opens successfully, else the no function is handed the error
const openLocalDb = () => new Promise((ok, no) => {
  const r = indexedDB.open("pointlog", 1);
  // this runs if the database does not exist yet, or if the version number on the browser (second param in indexedDB.open)
  r.onupgradeneeded = () => {
    r.result.createObjectStore("records", { keyPath: "id", autoIncrement: true });
    r.result.createObjectStore("meta")
  };
  // onsuccess globally sets the db
  r.onsuccess = () => { localDb = r.result; ok() };
  r.onerror = () => no(r.error)
});
// shorthand function to transact with localdb, defaults to readonly, s, a string, is the entity
// desired to interact w eg 'forms', 'records', 'meta', replace m w 'readwrite' to add to db
const tx = (s, m = "readonly") => localDb.transaction(s, m).objectStore(s);
// shorthand function to create a basic promise
const p = (r) => new Promise((ok, no) => {
  r.onsuccess = () => ok(r.result);
  r.onerror = () => no(r.error)
});
// saves the current forms and their fields to the local database
const saveForms = () => p(tx("meta", "readwrite").put(STATE.forms, "forms"));

// returns the active form from the list of forms
const currForm = () => STATE.forms.list.find(f => f.id === STATE.forms.active) || STATE.forms.list[0];

// updates the display of how many records are stored
const updateCount = async () => {
  const n = await p(tx("records").count());
  $("#count").textContent = n + (n === 1 ? " point" : " points")
};

/* --------- storage (supabase) ------------ */
let remoteDb, remoteDbCfg = false;

async function signinToSupabase(dburl, email, publickey, password) {
  // signin to remote db
  try { remoteDb = window.supabase.createClient(dburl, publickey); }
  catch (error) { alert(error); remoteDbCfg = false; renderExport(); return; }
  const { error } = await remoteDb.auth.signInWithPassword({ email: email, password: password });
  if (error) { alert(error.message); remoteDb = undefined; remoteDbCfg = false; renderExport(); }
  else {
    toast("connected to supabase");
    remoteDbCfg = { dburl, publickey, email };
    await p(tx("meta", "readwrite").put({ dburl, publickey, email }, "supabase"))
  }
}
async function signOutSupabase() {
  if (!remoteDb) return;
  const { error } = await remoteDb.auth.signOut()
  if (error) alert(error.message)
  else {
    toast("signed out");
    remoteDbCfg = false;
    remoteDb = null
    await p(tx("meta", "readwrite").delete("supabase"))
  }
}
async function connectRemoteDb(config) {
  // bring up a dialog to signin to a supabase db
  let d = el("dialog", { id: "dbsignin" },
    el("form", {
      onsubmit: async (e) => {
        e.preventDefault();
        const fd = new FormData(e.target);
        d.remove();
        await signinToSupabase(fd.get("dburl"), fd.get("username"), fd.get("publickey"), fd.get("pw"));
        renderExport();
      }
    },
      el("label", { for: "dburl" }, "Supabase URL ending in .supabase.co"),
      el("input", { type: "text", name: "dburl", value: remoteDbCfg?.dburl || null }),
      el("label", { for: "publickey" }, "Supabase publishable key starting with 'sb_publishable_...'"),
      el("input", { type: "text", name: "publickey", value: remoteDbCfg?.publickey || null }),
      el("label", { for: "username" }, "Supabase db user email"),
      el("input", { type: "text", name: "username", autocomplete: "email", value: remoteDbCfg?.email || null }),
      el("label", { for: "pw" }, "Supabase db user password"),
      el("input", { type: "password", name: "pw", autocomplete: "current-password" }),
      el("button", { class: "btn", type: "submit" }, "sign in"),
      el("button", {
        type: "button", class: "btn secondary", onclick: () => {
          remoteDbCfg = false
          signOutSupabase();
          renderExport();
          $("#dbsignin").remove();
        }
      }, "sign out")
    )
  )
  $("#view").appendChild(d)
  d.addEventListener('click', (e) => { if (e.target === d) d.remove() })
  d.showModal() // open dialog
}

/* ---------- state ---------- */
const TYPES = {
  counter: "Counter",
  choice: "Dropdown list",
  checkbox: "Checkbox",
  radio: "Radio Buttons",
  number: "Number",
  text: "Short text",
  note: "Long note",
};
const DEBUG = location.hostname === "localhost";
const METERS_P_S_MPH = 2.23694;
const STATE = {
  forms: null, // forms to select from 
  fields: [], // fields associated with active form
  inputs: {}, // inputs associated w active form on Log tab
  retainedValues: {}, // values kept after logging
  gpsFix: null, // current gps data
  gpsWatchId: null, // an ID to the gpsFix that allows us to turn it off
  gpsMsg: "Searching for GPS",
  currView: 'log', // the tab currently being show
  passiveLogIntervalId: null, // handle to the passiveLog interval so it can be altered
  activeTrigger: null, // the TriggerPoint that resulted in the last passive log
}

/* ----------- data definitions ----------- */
const TriggerPoint = {
  new: () => {return {id: crypto.randomUUID(), name: "", lat: 0, lon: 0, rad: 0.01, heading: null, headingTolerance: null, minSpeed: null, maxSpeed: null}},
  renderEditDiv: (tp) => {
    const html = [
      el("div", {}, 
        el("span", {}, "name"),
        el("input", {type:"text", value:tp.name, id:`tp_${tp.id}_name`})),
      el("div", {}, 
        el("span", {}, "latitude of trigger point"), 
        el("input", {type:"number", step:"any", value:tp.lat, id:`tp_${tp.id}_lat`})),
      el("div", {}, 
        el("span", {}, "longitude of trigger point"), 
        el("input", {type:"number", step:"any", value:tp.lon, id:`tp_${tp.id}_lon`})),
      el("div", {}, 
        el("span", {}, "radius (in miles) around trigger"), 
        el("input", {type:"number", step:"any", value:tp.rad, id:`tp_${tp.id}_rad`})),
      el("div", {}, 
        el("span", {}, "minimum speed (mph) to trigger"), 
        el("input", {type:"number", step:"any", value:tp.minSpeed, id:`tp_${tp.id}_minSpeed`})),
      el("div", {}, 
        el("span", {}, "max speed (mph) to trigger"), 
        el("input", {type:"number", step:"any", value:tp.maxSpeed, id:`tp_${tp.id}_maxSpeed`})),
      el("div", {}, 
        el("span", {}, "heading (0 to 360deg) to trigger"), 
        // TODO this isnt actually limiting the inputs to 0 to 360
        el("input", {type:"number", step:"any", min:"0", max:"360", value:tp.heading, id:`tp_${tp.id}_heading`})),
      el("div", {}, 
        el("span", {}, "heading tolerance"), 
        el("input", {type:"number", step:"any", value:tp.headingTolerance, id:`tp_${tp.id}_headingTolerance`})),
    ];
    html.forEach(elm => {
      elm.querySelector("input").addEventListener("change", (ch) => {
        let [_, targetId, field] = ch.target.id.split("_")
        let tp = currForm().triggerPoints.filter(p => p.id === targetId)[0]
        if (ch.target.type === "number") {
          tp[field] = ch.target.value === "" ? null : Number(ch.target.value)
        } else tp[field] = ch.target.value
        saveForms();
      })
    })
    return html
  }
}

/* ---------- GPS ---------- */
function startGps() {
  // tells the browser to start tracking location
  if (!navigator.geolocation) { STATE.gpsMsg = "This browser can’t read your location."; return }
  if (STATE.gpsWatchId != null) return;
  STATE.gpsWatchId = navigator.geolocation.watchPosition(
    pos => { // success callback function of watchPosistion
      STATE.gpsFix = pos;
      STATE.gpsMsg = "";
      paintGps()
    },
    e => { // error callback
      let errTxt = "Location is blocked. Allow it in Settings › Privacy & Security › Location Services."
      STATE.gpsMsg = e.code === 1 ? errTxt : "Searching for GPS… (" + e.code + ": " + e.message + ")";;
      paintGps()
    },
    { enableHighAccuracy: true, maximumAge: 5000, timeout: 30000 }
  )
}
function stopGps() {
  if (STATE.gpsWatchId != null) {
    // clears the location tracking to save battery
    navigator.geolocation.clearWatch(STATE.gpsWatchId);
    STATE.gpsWatchId = null;
    STATE.gpsFix = null;
  }
}
function paintGps() {
  // is called by the browser on an interval to update the gps display
  const g = $("#gps"); if (!g) return;
  if (!STATE.gpsFix) {
    g.className = "gps";
    g.textContent = STATE.gpsMsg;
  } else {
    const c = STATE.gpsFix.coords, acc = Math.round(c.accuracy), age = Math.round((Date.now() - STATE.gpsFix.timestamp) / 1000);
    g.className = "gps " + (acc <= 10 ? "good" : acc <= 30 ? "ok" : "poor");
    g.replaceChildren(
      el("strong", {}, "±" + acc + " m"),
      // el("span", { class: "coords" }, c.latitude.toFixed(4) + ", " + c.longitude.toFixed(4)), 
      el("strong", { class: "speed" }, Math.round((c.speed || 0) * METERS_P_S_MPH) + " mph"),
      el("span", {}, age < 2 ? "just now" : age > 60 ? Math.round(age / 60 * 100) / 100 + " m ago" : age + " s ago")
    )
  }

  const clock = $("#clock"); if (!clock) return;
  const t = new Date().toLocaleTimeString("en-US", { hour12: false })
  clock.replaceChildren(el("strong", {}, t))

}
// this tells the browser to call paintGps every 1 sec, returns an id that can be used to clearInterval()
setInterval(paintGps, 1000);
// restarts location tracking when the app reopens as  precaution
document.addEventListener("visibilitychange", () => { if (!document.hidden && $("#gps")) { stopGps(); startGps() } });

/* ---------- Log view ---------- */
function fieldInput(f) {
  // creates a input area for the custom field on the Log view
  let i;
  // long note
  if (f.type === "note") i = el("textarea", { rows: "3",  id: 'field-'+f.id });
  else if (f.type === "number") i = el("input", { type: "number", inputmode: "decimal", step: "any", id: 'field-'+f.id});
  else if (f.type === "checkbox") i = el("input", { type: "checkbox",  id: 'field-'+f.id });
  else if (f.type === "counter") {
    i = el("div", { class: "counter" }); i.count = 0;
    const out = el("output", { "aria-live": "polite" }, "0");
    // func to set the value of the counter display, prevent negative numbers
    const set = n => { i.count = Math.max(0, n); out.textContent = i.count };
    i.append(
      // + and - buttons for counter
      el("button", {
        type: "button", class: "cminus", "aria-label": "Subtract one",
        onclick: () => set(i.count - 1)
      },
        "−"
      ),
      out,
      el("button", {
        type: "button", class: "cplus", "aria-label": "Add one",
        onclick: () => set(i.count + 1)
      },
        "+"
      )
    )
  }
  // dropdown choice
  else if (f.type === "choice") i = el(
    "select", { id: 'field-'+f.id },
    // null option
    el("option", { value: "" }, "—"),
    // unpack opitions as option elements
    ...(f.options || []).map(o => el("option", { value: o }, o))
  )
  else if (f.type === "radio") {
    i = el("div", { "class": "radio-button" },
      // flatMap allows you to output multiple items per item in input array
      // then it flattens them into a 1d array
      ...(f.options || []).map((o, n) =>
        // do i need to assign checked?
        el("label", {},
          el("input", {
            type: "radio",
            name: "radio-" + f.id,
            id: 'field-'+f.id,
            value: o,
            // this fancy syntax will add the attribute "checked" only if n = 1
            ...(n === 0 && { "checked": "" })
          }),
          o
        )
      )
    );

  }
  // short text
  else i = el("input", { type: "text",  id: 'field'+f.id });
  STATE.inputs[f.id] = i;
  // restore kept values from previous Log event
  if (f.id in STATE.retainedValues) {
    const v = STATE.retainedValues[f.id];
    if (f.type === "checkbox") i.checked = v;
    else if (f.type === "counter") {
      i.count = v;
      i.querySelector("output").textContent = v
    }
    else if (f.type === "radio") {
      // click on same one
      i.querySelectorAll("input").forEach(x => x.checked = (x.value === v));
    }
    else i.value = v;
  }
  return el(
    f.type === "counter" || f.type === "radio" ? "div" : "label",
    { class: f.type === "checkbox" ? "field check" : "field" + (f.id in STATE.retainedValues ? " landscape-hidden" : "") },
    el("span", {}, f.label),
    i
  )
}
function formPicker(change) {
  // gets called when the formPicker selection in the header is changed
  STATE.forms.active = change.target.value;
  STATE.fields = currForm().fields;
  saveForms();
  ({
    log: renderLog,
    form: renderForm,
    records: renderRecords,
    export: renderExport
  })[STATE.currView]()
}
function renderLog() {
  // renders the 'Log' tab
  STATE.inputs = {};
  mount(
    // clock
    currForm().showClock ? el("div", { id: "clock", class: "clock" }) : null,
    // gps info bar
    el("div", { id: "gps", class: "gps" }, STATE.gpsMsg),
    // populates the field inputs
    ...STATE.fields.map(fieldInput),
    // button to save data w location
    el("button", { id: "logbtn", class: "btn", onclick: (e) => {logPoint()} }, "Log")
  );
  paintGps()
}
async function logPoint(passive = false, passiveData = {}) {
  // inserts the data on the active form into the db
  const b = $("#logbtn"); b.disabled = true;
  console.log({passive})
  try {
    if (!STATE.gpsFix || Date.now() - STATE.gpsFix.timestamp > 15000) {
      // location data is stale or unknown
      b.textContent = "Getting GPS fix…";
      // try to get location, this is getCurrentPosition whereas startGps() uses watchPostion
      // here getCurrentPosition will resolve or reject the promise
      STATE.gpsFix = await new Promise((ok, no) => navigator.geolocation.getCurrentPosition(
        ok, no, { enableHighAccuracy: true, timeout: 20000, maximumAge: 0 }
      ))
    }
    const c = STATE.gpsFix.coords, data = {};
    // collect data from fields
    for (const f of STATE.fields) {
      const i = STATE.inputs[f.id];
      if (f.type === "checkbox") data[f.label] = i.checked
      else if (f.type === "counter") data[f.label] = i.count
      else if (f.type === "number") data[f.label] = (i.value === "" ? "" : Number(i.value))
      else if (f.type === "radio") data[f.label] = i.querySelector('input:checked')?.value
      else data[f.label] = i.value.trim()
    }
    // add passive Data
    if (passive) Object.assign(data, passiveData)
    // uses shorthand functions to add to db
    await p(tx("records", "readwrite").add({
      uid: crypto.randomUUID(),
      ts: new Date().toISOString(),
      form: currForm().name,
      lat: c.latitude,
      lon: c.longitude,
      acc: c.accuracy,
      alt: c.altitude,
      data
    }));
    // update the working version of the 'kept' fields, values that should persist between logs
    for (const f of STATE.fields) {
      if (f.keep) STATE.retainedValues[f.id] = data[f.label];
      else delete STATE.retainedValues[f.id];
    }
    await p(tx("meta", "readwrite").put(STATE.retainedValues, "kept")) // add kept fields to db
    toast("Logged, ±" + Math.round(c.accuracy) + " m");
    await updateCount();
    if (!passive) renderLog(); // reload the Log screen
    else $("#logbtn").disabled = false
  } catch (e) {
    // some error occurred
    toast(e && e.code === 1 ? "Location is blocked for geologger." : "No GPS fix yet. Try again with a clear view of the sky.");
    console.log(e);
    b.disabled = false;
    b.textContent = "Log"
  }
}
function haversine(lat1, lon1, lat2, lon2) {
  // lat and lon in degrees
  // return great circle distance in miles
  const r = (deg) => deg * Math.PI  / 180;
  const cos = (th) => Math.cos(th)
  let havtheta = (1 - cos(r(lat2 - lat1)) + cos(r(lat1)) * cos(r(lat2)) * (1 - cos(r(lon2 - lon1)))) / 2;
  let theta = 2 * Math.asin(Math.sqrt(havtheta))
  return theta * 3959; // radius of earth in miles
}

function passiveLog() {
  // log when passing set points
  if (!STATE.gpsFix) return;
  if (STATE.currView !== 'log') return;
  // console.log('hello')
  let triggered = false;
  if (!!currForm().usesTriggerPoints) {
    let { latitude, longitude, heading, speed } = STATE.gpsFix.coords;
    (currForm().triggerPoints || []).forEach(tp => {
      let hSpan = 2 * tp.headingTolerance
      let hOffset = (( heading - (tp.heading - tp.headingTolerance) ) + 360) % 360 // difference between recorded heading and desired
      speed = speed * METERS_P_S_MPH
      if (
        // this triggerPoint has not already caused a passive Log
        tp !== STATE.activeTrigger &&
        // heading on triggerPoint is either not set (user doesn't care) or falls into desired range
        (tp.heading === null || (hOffset <= hSpan && heading !== null)) &&
        // minspeed on triggerPoint is either not set (user doesn't care) or falls into desired range
        (tp.minSpeed === null || speed >= tp.minSpeed) &&
        // maxspeed, will log if speed is null
        (tp.maxSpeed === null || speed <= tp.maxSpeed) &&
        haversine(tp.lat, tp.lon, latitude, longitude) < tp.rad
      ) {
        STATE.activeTrigger = tp;
        logPoint(true, { passive: true, speed, heading, triggerName: tp.name });
        triggered = true;
      }
    });
    if (!triggered) {
      console.log('over here', STATE.activeTrigger)
      // if nothing triggered reset the active trigger
      STATE.activeTrigger = null;
    }
  }
}

/* ---------- Points view ---------- */
function editRecord(rec) {
  // create a popup to allow the user to edit the rec being viewed

  // fields common to every record
  const toLocalInput = iso => {
    const d = new Date(iso);
    d.setMinutes(d.getMinutes() - d.getTimezoneOffset()); // timezone math from utc 
    return d.toISOString().slice(0, 19);  // slice off the z
  };
  const basefields = {
    // [field type, display name, transformation func]
    lat: "lattitude",
    lon: "longitude",
    acc: "accuracy",
    alt: "altitude",
  }

  const basefielddivs = Object.fromEntries(
    Object.entries(basefields).map(([k, v]) => [
      k,
      el("div", { class: "kv" }, el("span", {}, v), el("input", { "type": "number", "value": rec[k] }))
    ],
    ))
  basefielddivs['ts'] = el("div", { class: "kv" },
    el("span", {}, "timestamp"), el("input", { "type": "datetime-local", "step": "1", "value": toLocalInput(rec.ts) })
  )

  // form specific data fields
  function editFieldHtml(k, v) {
    let inputarea = {
      string: el("input", { type: "text", value: String(v) }),
      number: el("input", { type: "number", value: v }),
      boolean: el("input", { type: "checkbox", class: "field check", ...(v ? { checked: "" } : {}) })
    }
    let input = inputarea[typeof v]
    return el("div", { class: "kv" },
      el("span", {}, k),
      el("button", {
        class: "link danger", style: "float:right", "data-fieldname": k, onclick: (e) => {
          specificdivs[k].remove();
          delete specificdivs[k];
        }
      }, "Remove"),
      el("select", {
        class: 'edit-field-type', name: `data-${k}-type`, onchange: (ch) => {
          input.replaceWith(inputarea[ch.target.value]); input = inputarea[ch.target.value];
        }
      },
        ["number", "string", "boolean"].map(e => el("option", { value: e, ...((typeof v) === e ? { selected: "" } : {}) }, e))
      ),
      input
    )
  }
  const specificdivs = Object.fromEntries(Object.entries(rec.data).map(([k, v]) => [k, editFieldHtml(k, v)]))

  let d = el("dialog", {},
    el("span", {}, 'Edit Record'),
    ...Object.values(basefielddivs),
    el("div", { class: "edit-data" },
      el("span", {}, "Edit custom data"),
      el("div", { id: "custom-data-edit" }, ...Object.values(specificdivs)),
      el("button", {
        class: 'btn secondary', onclick: () => {
          let name = prompt("field name?")
          specificdivs[name] = editFieldHtml(name, "")
          $("#custom-data-edit").appendChild(specificdivs[name])
        }
      }, "Add custom field")
    ),
    el("button", {
      class: "btn", onclick: (e) => {
        // gather current values on form
        const basefields = Object.fromEntries(Object.entries(basefielddivs).map(([k, v]) => [k, Number(v.querySelector("input").value)]))
        basefields.ts = new Date(basefielddivs.ts.querySelector("input").value).toISOString()
        const datafields = Object.fromEntries(Object.entries(specificdivs).map(([k, v]) => {
          let finalv, dtype = v.querySelector("select.edit-field-type").value;
          if (dtype === 'string') finalv = String(v.querySelector("input").value)
          else if (dtype === 'number') finalv = Number(v.querySelector("input").value)
          else if (dtype === 'boolean') finalv = Boolean(v.querySelector("input").checked)

          return [k, finalv]
        }))
        const newrec = {
          ...rec,
          ...basefields,
          data: datafields
        }
        newrec.synced = false

        alterRecord(newrec, d);
      }
    }, "save")
  )
  // Close when clicking outside the dialog box
  d.addEventListener('click', (e) => { if (e.target === d) d.remove() })

  $("#view").appendChild(d)
  d.showModal() // open dialog
}

async function alterRecord(newrec, dialog) {
  // alter the record in the db
  try {
    const res = await p(tx("records", "readwrite").put(newrec));
    console.log(res);
  } catch (e) {
    console.log(e);
    alert("epic fail!!!!")
  }
  dialog.remove();
  renderRecords();
}

async function renderRecords() {
  // renders the points tab
  const rs = (await p(tx("records").getAll())).reverse().filter(r => r.form === currForm().name); // filter out records not relating to the selected form

  mount(
    rs.length ? null : el("p", { class: "empty" }, "No points yet. Open Log and tap Log point."),
    rs.map(r => el("article", { class: "rec" }, // create display for each record
      el("div", { class: "rhead" },
        el("time", {}, new Date(r.ts).toLocaleString()),
        // add delete button
        el("button", {
          class: "link danger",
          onclick: async () => {
            if (confirm("Delete this point?")) {
              await p(tx("records", "readwrite").delete(r.id));
              await updateCount();
              console.log(r)
              if (remoteDb) {
                const { error } = await remoteDb.from("records").delete().eq("uid", r.uid)
                if (error) alert("failed to delete in cloud: " + error.message)
              }
              renderRecords()
            }
          }
        },
          "Delete"
        ),
        el("button", {
          class: "link danger",
          onclick: async () => editRecord(r)
        }, "Edit")
      ),
      r.form ? el("div", { class: "hint" }, r.form) : null, // skips if no form name on record
      el("div", { class: "coords" }, r.lat.toFixed(6) + ", " + r.lon.toFixed(6) + " (±" + Math.round(r.acc) + " m)"),
      // iterate thru attached data to display
      Object.entries(r.data).map(
        ([k, v]) => el("div", { class: "kv" }, el("span", {}, k), String(v)
        )),
      // el("a", { class: "link", href: "https://maps.apple.com/?ll=" + r.lat + "," + r.lon }, "Open in Maps") // open in maps link
    ))
  )
}

/* ---------- Fields view ---------- */
function move(n, d) {
  // swaps field at index n up or down d, rerenders and saves to db
  [STATE.fields[n], STATE.fields[n + d]] = [STATE.fields[n + d], STATE.fields[n]];
  saveForms();
  renderForm()
}
function newForm() {
  // handler for creating a new form entity
  const n = (prompt("Name for the new form:") || "").trim();
  if (!n) return;
  // new form
  if (n in STATE.forms.list.map(f => f.name)) return alert('cannot reuse form name')

  const f = {
    id: uid(),
    name: n,
    fields: [{ id: uid(), label: "Note", type: "text" }] // default field
  };
  STATE.forms.list.push(f);
  STATE.forms.active = f.id;
  STATE.fields = f.fields;
  saveForms();
  renderForm();
  updateFormSelection();
}
function renameForm() {
  // handler to rename active form
  const old = currForm().name
  const n = (prompt("Rename form:", old) || "").trim();
  if (!n) return;
  if (n != old && STATE.forms.list.map(f => f.name).includes(n)) return alert('cannot reuse name ' + n)
  currForm().name = n;
  saveForms();
  renderForm();
  updateFormSelection();
}
function deleteForm() {
  // handler to delete current form 
  const c = currForm();
  if (!confirm("Delete the form “" + c.name + "”? Saved points keep their data.")) return;
  STATE.forms.list = STATE.forms.list.filter(f => f !== c); // remove from list
  // set active to first in list
  STATE.forms.active = STATE.forms.list[0].id;
  STATE.fields = STATE.forms.list[0].fields;
  saveForms();
  renderForm();
  updateFormSelection();
}
function renderForm() {
  // renders the Fields tab
  mount(
    // form level controls, new rename delete
    el("div", {},
      el("button", { class: "link", onclick: newForm }, "New form"),
      el("button", { class: "link", onclick: renameForm }, "Rename"),
      el("span", {}, "Show clock?", 
        el("input", {
          type: "checkbox", 
          checked: currForm().showClock || false, 
          onchange: (e) => {
            currForm().showClock = e.target.checked;
            saveForms()
      }})),
      // add a delete form button only if there are multiple forms
      STATE.forms.list.length > 1 ? el("button", { class: "link danger", onclick: deleteForm }, "Delete form") : null
    ),
    el("p", { class: "hint" }, "Choose what you record with each point. Saved points keep the field names they were logged with."),
    // map the existing fields for this form to their saved settings on the Fields tab
    STATE.fields.map((f, n) => {
      // field name
      const lab = el("input", { type: "text", value: f.label, name: "name-"+f.id, "aria-label": "Field name" });
      lab.addEventListener("change", () => {
        f.label = lab.value.trim() || "Untitled";
        saveForms()
      });
      // drop down selector to select field type
      const sel = el(
        "select",
        { "aria-label": "Field type", name: "type-"+f.id },
        Object.entries(TYPES).map(([k, t]) => el("option", { value: k }, t))
      );
      sel.value = f.type;
      sel.addEventListener("change", () => {
        f.type = sel.value;
        saveForms();
        renderForm()
      });
      let opt = null;
      // for dropdown field types, store the values of the options as an array
      if (f.type === "choice" || f.type === "radio") {
        let placeholderStr = TYPES[f.type] + ', separated by commas'
        // display in input text
        opt = el(
          "input",
          { type: "text", name: "options-"+f.id, value: (f.options || []).join(", "), placeholder: placeholderStr, "aria-label": "Choices" }
        );
        // store on object
        opt.addEventListener("change", () => {
          f.options = opt.value.split(",").map(s => s.trim()).filter(Boolean);
          saveForms()
        })
      }
      // checkbox that determines if this fields value is preserved between logs
      const keepBox = el("input", { type: "checkbox" });
      keepBox.checked = !!f.keep;
      keepBox.addEventListener("change", () => {
        f.keep = keepBox.checked;
        if (!f.keep) delete STATE.retainedValues[f.id];
        saveForms()
      });
      const keepRow = el("label", { class: "field check" }, el("span", {}, "Keep value after logging"), keepBox);
      return el(
        "div", { class: "frow" },
        lab, sel, opt, keepRow,
        el("div", {},
          // button to move the field up in the list, is disabled if at top
          el("button", { class: "link", disabled: n === 0, onclick: () => move(n, -1) }, "Move up"),
          // button to move the field down in the list, is disable if already at bottom
          el("button", { class: "link", disabled: n === STATE.fields.length - 1, onclick: () => move(n, 1) }, "Move down"),
          // delete field button
          el("button", {
            class: "link danger",
            onclick: () => {
              if (confirm("Remove “" + f.label + "”? Saved points keep their data.")) {
                STATE.fields.splice(n, 1);
                saveForms();
                renderForm()
              }
            }
          }, "Remove")
        )
      )
    }),
    el( // button to add a new field
      "button",
      {
        class: "btn secondary", onclick: () => {
          STATE.fields.push({ id: uid(), label: "New field", type: "text" }); // default new field
          saveForms();
          renderForm();
        }
      },
      "Add field"
    ),
    // triggerPoints
    el("p", {}, "Auto-log data at specified points?", 
      el("input", {type: "checkbox", checked: currForm().usesTriggerPoints || false, onchange: (e) => {
        currForm().usesTriggerPoints = e.target.checked;
        saveForms();
        renderForm();
    }})), 
    (currForm().usesTriggerPoints ? [
      el("span", {}, "Interval to check (s)"),
      el("input", {type: "number", value: currForm().autoLogInterval || 1, onchange: async (e) => {
        currForm().autoLogInterval = Number(e.target.value);
        await saveForms();
        clearInterval(STATE.passiveLogIntervalId);
        STATE.passiveLogIntervalId = setInterval(passiveLog, currForm().autoLogInterval * 1000)
      }})
    ] : null)
    ,
    ...(currForm().usesTriggerPoints ? (currForm().triggerPoints || []).map(tp => {
      return el("div", {class: "frow"},
        TriggerPoint.renderEditDiv(tp),
        el("button", {class: "link danger", onclick: () => {
          currForm().triggerPoints = currForm().triggerPoints.filter(p => p.id != tp.id);
          saveForms();
          renderForm();
        }}, "Remove")
      )
    })
    : []),
    currForm().usesTriggerPoints ? el("button", {class: "btn secondary", onclick: () => {
      if (currForm().triggerPoints === undefined) currForm().triggerPoints = [TriggerPoint.new()];
      else currForm().triggerPoints.push(TriggerPoint.new());
      saveForms();
      renderForm();
    }}, "Add trigger point") : null
  )
}

/* ---------- Export view ---------- */
async function exportFile(kind) {
  // function to run the export

  // get all records
  const records = await p(tx("records").getAll());
  if (!records.length) { toast("No points to export yet."); return }

  const day = new Date().toISOString().slice(0, 10);
  let text, name, type;
  if (kind === "csv") {
    // all column names
    const labels = [...new Set(records.flatMap(r => Object.keys(r.data)))];
    // helper function for cleaning data for csv
    const q = (v) => {
      // replace nulls and undefineds w ""
      v = v == null ? "" : String(v);
      // tests if any quotes or newlines exist, if they do, quotes the whole value, converting quotes to double quotes
      return /[",\r\n]/.test(v) ? '"' + v.replace(/"/g, '""') + '"' : v
    };
    const rows = [
      ["id", "timestamp", "form", "latitude", "longitude", "accuracy_m", "altitude_m", ...labels],
      ...records.map(r => [r.id, r.ts, r.form, r.lat, r.lon, r.acc, r.alt, ...labels.map(l => r.data[l])])
    ];
    // start with a BOM (byte order mark) to indicate encoding is utf8
    text = "\ufeff" + rows.map(r => r.map(q).join(",")).join("\r\n");
    name = "geologger-" + day + ".csv";
    type = "text/csv"
  } else { // assumed is json
    // json doesnt need a BOM
    text = JSON.stringify({
      type: "FeatureCollection", features: records.map(r => ({
        type: "Feature",
        geometry: { type: "Point", coordinates: r.alt != null ? [r.lon, r.lat, r.alt] : [r.lon, r.lat] },
        properties: { id: r.id, timestamp: r.ts, form: r.form, accuracy_m: r.acc, ...r.data }
      }))
    }, null, 2);
    name = "geologger-" + day + ".geojson";
    type = "application/json";
  }
  await deliver(text, name, type)
}
async function deliver(text, name, type) {
  // interacts wiht the browsers download function to save the data
  const file = new File([text], name, { type });
  if (navigator.canShare && navigator.canShare({ files: [file] })) {
    // pulls up the iphone share utility which can allow the user to send it somewhere or save it to files
    try {
      await navigator.share({ files: [file] }); return
    } catch (e) {
      if (e.name === "AbortError") return
    }
  }
  // if the browser is able to use the 'share' funciton it does taht and returns
  // if not this will try to download the data
  const a = el("a", { href: URL.createObjectURL(file), download: name });
  document.body.append(a);
  a.click();
  a.remove()
}
function backupForms() {
  // create a backup of all form data including fields
  const day = new Date().toISOString().slice(0, 10);
  deliver(
    JSON.stringify({ geologger: "forms", version: 1, list: STATE.forms.list }, null, 2), // hmmm hardcoded version 
    "geologger-forms-" + day + ".json",
    "application/json"
  )
}
function restoreForms() {
  // load forms from json file saved by backupForms
  const inp = el("input", { type: "file", accept: "application/json,.json", style: "display:none" });
  document.body.append(inp);
  inp.addEventListener("change", async () => {
    try {
      // this seems like a possible buggy area if restoring a form with an existing name
      const d = JSON.parse(await inp.files[0].text());
      if (d.geologger !== "forms" || !Array.isArray(d.list) || !d.list.length) throw 0; // invalid input
      for (const f of d.list) {
        let name = String(f.name || "Restored form");
        // make sure imported form name does not match any form names currently in state
        while (STATE.forms.list.some(x => x.name === name)) name += " (restored)";
        STATE.forms.list.push({
          id: uid(), // do i wanna redo the uid? or keep the old one? prob redo incase it matches an existing one
          name,
          showClock: f.showClock || false,
          usesTriggerPoints: f.usesTriggerPoints || false,
          fields: (Array.isArray(f.fields) ? f.fields : []).map(x => ({
            id: uid(),
            label: String(x.label || "Untitled"),
            type: TYPES[x.type] ? x.type : "text",
            options: Array.isArray(x.options) ? x.options.map(String) : [],
            keep: !!x.keep
          })),
          // TODO add checking, should be in TriggerPoint def
          triggerPoints: (Array.isArray(f.triggerPoints) ? f.triggerPoints : [])
        })
      }
      await saveForms();
      toast("Restored " + d.list.length + (d.list.length === 1 ? " form" : " forms"));
      renderExport();
      updateFormSelection();
    } catch (e) {
      toast("That file isn’t a geologger form backup.")
    }
    inp.remove()
  });
  inp.click()
}
async function dbSync() {
  // pushes local logs to the remote database

  const { data: { session } } = await remoteDb.auth.getSession();
  if (!session) return toast("yer sign in is jacked up, go to Export Tab to fix")

  const records = await p(tx("records").getAll())
  const toSubmit = records.filter(r => !r.synced)
  for (let i = 0; i < toSubmit.length; i += 200) {
    const chunk = toSubmit.slice(i, i + 200); // do upload in chunks of 200 records
    const rows = chunk.map(r => ({
      uid: r.uid ??= crypto.randomUUID(),   // gives older records an id
      ts: r.ts, form: r.form, lat: r.lat, lon: r.lon, acc: r.acc, alt: r.alt,
      data: r.data
    }));
    const { error } = await remoteDb.from("records").upsert(rows, { onConflict: "uid" });
    if (error) return toast("Sync failed: " + error.message);
    const store = tx("records", "readwrite");
    await chunk.forEach(r => store.put({ ...r, synced: true })); // update records in local db to be true
  }
  toast('synced')
}
async function renderExport() {
  // render the export tab
  const n = await p(tx("records").count());
  mount(
    el("p", { class: "hint" }, n + (n === 1 ? " point is" : " points are") + " stored on this phone. Export regularly: clearing Safari data or deleting the app erases them."),
    remoteDbCfg ?
      el("div", {},
        el("button", { class: "btn", onclick: dbSync }, "Sync to supabase DB"),
        el("button", { class: "btn secondary", onclick: () => connectRemoteDb(true) }, "Alter supabase connection")) :
      el("button", { class: "btn", onclick: () => connectRemoteDb(false) }, "Connect supabase DB"),
    el("button", { class: "btn", onclick: () => exportFile("csv") }, "Export CSV"),
    el("button", { class: "btn", onclick: () => exportFile("geojson") }, "Export GeoJSON"),
    el("button", { class: "btn secondary", onclick: backupForms }, "Back up forms"),
    el("button", { class: "btn secondary", onclick: restoreForms }, "Restore forms from backup"),
    el("p", { class: "hint" }, "A form backup holds your field setup only, not your points."),
    el("button", {
      class: "btn danger-btn",
      onclick: async () => {
        if (n && confirm("Delete all " + n + " points? This can’t be undone.")) {
          await p(tx("records", "readwrite").clear());
          await updateCount();
          renderExport()
        }
      }
    }, "Delete all points"
    )
  )
}

/* ---------- navigation + startup ---------- */
function show(v) {
  // navigates between the different tabs
  STATE.currView = v;
  document.querySelectorAll("nav button").forEach(b => b.setAttribute("aria-current", b.dataset.v === v));
  // assign the view a class according to the current tab so we can style them differently
  $("#view").className = v;
  if (v === "log") {
    // view log tab, start up the gps tracking and render page
    startGps();
    renderLog()
  }
  else {
    // if not on log, turn off gps to save power
    stopGps();
    ({
      // this syntax is an alternative to if else branches
      // it sets up a object that maps to what function to call, then indexes with v and calls it
      records: renderRecords,
      form: renderForm,
      export: renderExport
    })[v]()
  }
  // browser function
  scrollTo(0, 0)
}

function updateFormSelection() {
  $("#form-picker").replaceChildren(...STATE.forms.list.map(f => el("option", { value: f.id }, f.name)))
  $("#form-picker").value = STATE.forms.active
}

// the 'main' of the webapp, starts when opens
(async () => {
  // error reporting
  window.addEventListener("unhandledrejection", e => toast("Something went wrong: " + (e.reason?.message || e.reason)));
  // connect to local indexedDb
  await openLocalDb();

  // connect to remote supabase
  remoteDbCfg = await p(tx("meta").get("supabase")) // if not setup will return undefined

  if (remoteDbCfg) {
    remoteDb = window.supabase.createClient(remoteDbCfg.dburl, remoteDbCfg.publickey);
    const { data: { session } } = await remoteDb.auth.getSession();
    if (!session) alert('supabase sign in has expired. use Alter db connection to sign in again')
  }

  // setup state variables
  STATE.forms = await p(tx("meta").get("forms"));
  if (!STATE.forms) {
    // legacy from initial version which didnt have multiple forms
    const old = await p(tx("meta").get("fields"));
    const first = {
      id: uid(),
      name: "My form",
      fields: old || [{ id: uid(), label: "Note", type: "text" }]
    };
    STATE.forms = { active: first.id, list: [first] };
    await saveForms()
  }
  STATE.fields = currForm().fields;
  STATE.retainedValues = await p(tx("meta").get("kept")) || {};
  if (currForm().usesTriggerPoints) {
    if (typeof currForm().autoLogInterval !== 'number') {
      currForm().autoLogInterval = 1
      await saveForms()
    }
    STATE.passiveLogIntervalId = setInterval(passiveLog, currForm().autoLogInterval * 1000)
  }

  // add functionality to nav buttons
  // any html attribute with data- is ignored by the browser and can be accessed in js by .dataset
  document.querySelectorAll("nav button").forEach(b => b.addEventListener("click", () => show(b.dataset.v)));
  await updateCount();

  // set up form selector
  $("#form-picker").addEventListener("change", formPicker)
  updateFormSelection();

  // default to log view
  show("log");
  // if the browser is not saving stuff, ask it to
  if (navigator.storage && navigator.storage.persist) navigator.storage.persist();
  // set up the serviceworker (which saves this apps files to the browser and allows it to work offline)
  if (
    "serviceWorker" in navigator &&
    !location.hostname.endsWith("trycloudflare.com") && // these lines will prevent the service worker form doing anything while debugging
    location.hostname !== "localhost"
  )
    navigator.serviceWorker.register("sw.js").catch(() => { });
})().catch(e => { $("#view").textContent = "Some big ol error: " + e.message }); // catchall error
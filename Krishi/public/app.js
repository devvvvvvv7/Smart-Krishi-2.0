(async function () {
  "use strict";
  const $ = id => document.getElementById(id);
  function renderMarkdown(markdown) {
    const escape=value=>String(value).replace(/[&<>"']/g,char=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[char]));
    const inline=value=>escape(value).replace(/\*\*(.+?)\*\*/g,"<strong>$1</strong>").replace(/\*([^*]+)\*/g,"<em>$1</em>").replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g,'<a href="$2" target="_blank" rel="noopener noreferrer">$1 ↗</a>').replace(/`([^`]+)`/g,"<code>$1</code>");
    const lines=String(markdown||"").replace(/\r/g,"").split("\n"),html=[];let list=null;
    const closeList=()=>{if(list){html.push(`</${list}>`);list=null;}};
    for(const raw of lines){const line=raw.trim();if(!line){closeList();continue;}if(/^---+$/.test(line)){closeList();html.push("<hr>");continue;}const heading=line.match(/^(#{1,4})\s+(.+)/);if(heading){closeList();const level=Math.min(4,heading[1].length+1);html.push(`<h${level}>${inline(heading[2])}</h${level}>`);continue;}const bullet=line.match(/^[-*]\s+(.+)/),numbered=line.match(/^\d+[.)]\s+(.+)/);if(bullet||numbered){const type=numbered?"ol":"ul";if(list!==type){closeList();list=type;html.push(`<${type}>`);}html.push(`<li>${inline((bullet||numbered)[1])}</li>`);continue;}closeList();html.push(`<p>${inline(line)}</p>`);}closeList();return html.join("");
  }
  window.renderAiContent=(element,text)=>{element.classList.add("ai-rich");element.innerHTML=renderMarkdown(text);};
  const showConnectionError = error => {
    console.error(error);
    $("connection").textContent = error?.message || "Firebase connection failed";
    document.querySelector(".status").classList.remove("live");
  };

  if (!window.firebase) return showConnectionError(new Error("Firebase library failed to load"));
  firebase.initializeApp(window.firebaseConfig);
  const db = firebase.database();
  let userId = "";
  try {
    const credential = await firebase.auth().signInAnonymously();
    userId = credential.user.uid;
  } catch (error) {
    showConnectionError(error);
    return;
  }

  let sensors = { temperature: 0, humidity: 0, soilMoisture: 0, rainDetected: false };
  let historyChart = null;
  let currentSensorsExist = false;
  let currentRelayExists = false;
  let currentHistory = [];
  let historyQuery = null;
  let historyHandler = null;
  const speechLanguages = {English:"en-IN",Hindi:"hi-IN",Bengali:"bn-IN",Marathi:"mr-IN",Telugu:"te-IN",Tamil:"ta-IN",Gujarati:"gu-IN",Urdu:"ur-IN",Kannada:"kn-IN",Odia:"or-IN",Malayalam:"ml-IN",Punjabi:"pa-IN",Assamese:"as-IN",Sanskrit:"sa-IN",Konkani:"kok-IN",Maithili:"mai-IN",Nepali:"ne-NP"};
  const clamp = value => Math.max(0, Math.min(100, Number(value) || 0));
  const rainBoolean = value => value === true || value === 1 || String(value).toLowerCase() === "yes" || String(value).toLowerCase() === "true";

  function renderSensors(value) {
    sensors = { ...sensors, ...value };
    if (value.relayStatus === "ON" || value.relayStatus === "OFF") {
      $("relay").checked = value.relayStatus === "ON";
      $("relayText").textContent = value.relayStatus;
      if ($("relayCardStatus")) $("relayCardStatus").textContent = value.relayStatus;
    }
    ["temperature", "humidity", "soilMoisture"].forEach(key => {
      const number = Number(sensors[key]);
      $(key).textContent = Number.isFinite(number) ? number.toFixed(1) : "--";
    });
    $("temperatureBar").style.width = `${clamp(sensors.temperature * 2)}%`;
    $("humidityBar").style.width = `${clamp(sensors.humidity)}%`;
    $("soilBar").style.width = `${clamp(sensors.soilMoisture)}%`;
    $("soilLabel").textContent = sensors.soilMoisture < 30 ? "Dry — irrigation may be needed" : sensors.soilMoisture <= 70 ? "Moderate moisture" : "Wet soil";
    $("rainStatus").textContent = sensors.rainDetected ? "🌧 Raining" : "☀ Dry";
    $("rainHint").textContent = sensors.rainDetected ? "Delay irrigation and inspect drainage" : "No rain detected";
    $("updated").textContent = value.lastUpdated ? `Updated ${new Date(value.lastUpdated).toLocaleString()}` : "Live Firebase data";
    $("connection").textContent = "Live";
    document.querySelector(".status").classList.add("live");
    renderAlerts();
  }
  function renderAlerts() {
    const items = [];
    if (sensors.soilMoisture < 30) items.push(["danger", "Soil is dry. Check the crop root zone and consider irrigation."]);
    else if (sensors.soilMoisture > 75) items.push(["warning", "Soil is very wet. Pause irrigation and check drainage."]);
    else items.push(["good", "Soil moisture is in the moderate range."]);
    if (sensors.temperature >= 35) items.push(["danger", "High-temperature stress risk. Irrigate early morning and protect young plants."]);
    if (sensors.humidity >= 80) items.push(["warning", "High humidity may increase fungal-disease risk. Inspect leaves and improve airflow."]);
    if (sensors.rainDetected) items.push(["good", "Rain detected. Automatic irrigation should remain off."]);
    $("alerts").innerHTML = items.map(([type, text]) => `<p class="alert ${type}">${text}</p>`).join("");
  }

  db.ref("agriculture").on("value", snapshot => {
    currentSensorsExist = snapshot.exists();
    if (currentSensorsExist) renderSensors(snapshot.val());
  }, showConnectionError);
  db.ref("sensors").on("value", snapshot => {
    if (currentSensorsExist || !snapshot.exists()) return;
    const value = snapshot.val();
    renderSensors({
      temperature: value.temperature,
      humidity: value.humidity,
      soilMoisture: value.soil ?? value.soilMoisture,
      rainDetected: rainBoolean(value.rain ?? value.rainDetected),
      lastUpdated: value.lastUpdated
    });
  }, showConnectionError);

  function renderRelay(value) {
    const mode = value.mode || (value.manual === false ? "auto" : "manual");
    const status = sensors.relayStatus || value.status || value.state || "OFF";
    $("mode").value = mode;
    $("relay").checked = status === "ON";
    $("relayText").textContent = status;
    if($("relayCardStatus")) $("relayCardStatus").textContent = status;
    $("relay").disabled = mode !== "manual";
    $("relayCopy").textContent = value.reason || (mode === "auto" ? "Automatic mode follows the configured soil-moisture threshold." : mode === "scheduled" ? "Scheduled mode follows the saved daily irrigation timer. Pump stays OFF outside its run window." : "Manual control is active.");
  }
  db.ref("relay_control").on("value", snapshot => {
    currentRelayExists = snapshot.exists();
    if (currentRelayExists) { const value=snapshot.val(); renderRelay(value); const auto=value.autoThreshold||{}; if(auto.soilMoistureBelow!=null){$("threshold").value=auto.soilMoistureBelow;$("thresholdValue").textContent=auto.soilMoistureBelow;} if(auto.soilMoistureAbove!=null&&$("thresholdStop")){$("thresholdStop").value=auto.soilMoistureAbove;$("thresholdStopValue").textContent=auto.soilMoistureAbove;} if(auto.enabled!=null)$("autoEnabled").checked=Boolean(auto.enabled); }
  }, showConnectionError);
  db.ref("relay").on("value", snapshot => {
    if (!currentRelayExists && snapshot.exists()) renderRelay(snapshot.val());
  }, showConnectionError);

  $("relay").addEventListener("change", async event => {
    const status = event.target.checked ? "ON" : "OFF";
    try {
      await Promise.all([db.ref("relay_control/status").set(status), db.ref("relay/state").set(status)]);
    } catch (error) {
      event.target.checked = !event.target.checked;
      alert("Relay update failed: " + error.message);
    }
  });
  $("mode").addEventListener("change", async event => {
    const mode = event.target.value;
    try {
      await Promise.all([db.ref("relay_control/mode").set(mode), db.ref("relay/manual").set(mode === "manual")]);
    } catch (error) {
      alert("Mode update failed: " + error.message);
    }
  });
  $("threshold").addEventListener("input", event => $("thresholdValue").textContent=event.target.value);
  $("thresholdStop")?.addEventListener("input", event => $("thresholdStopValue").textContent=event.target.value);
  $("saveThreshold").addEventListener("click", async () => {
    const button=$("saveThreshold"); button.disabled=true;
    try { const start=Number($("threshold").value),stop=Number($("thresholdStop")?.value||45);if(stop<=start)throw new Error("Stop threshold must be higher than start threshold.");await db.ref("relay_control/autoThreshold").set({soilMoistureBelow:start,soilMoistureAbove:stop,enabled:$("autoEnabled").checked}); button.textContent="Saved ✓"; }
    catch(error){ alert("Threshold update failed: "+error.message); }
    finally { setTimeout(()=>{button.disabled=false;button.textContent="Save automation";},1200); }
  });

  function renderHistory(value) {
    const rows = Object.values(value || {}).filter(row => row?.timestamp).sort((a, b) => String(a.timestamp).localeCompare(String(b.timestamp)));
    currentHistory = rows;
    const labels = rows.map(row => new Date(row.timestamp).toLocaleString([], { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" }));
    const definitions = [["Temperature °C", "temperature", "#df8b54"], ["Humidity %", "humidity", "#4d9ac6"], ["Soil moisture %", "soilMoisture", "#287a55"]];
    const datasets = definitions.map(([label, key, color]) => ({ label, data: rows.map(row => Number(row[key])), borderColor: color, backgroundColor: color, tension: .3, pointRadius: rows.length > 50 ? 0 : 2 }));
    if (!window.Chart) return;
    if (historyChart) historyChart.destroy();
    historyChart = new Chart($("historyChart"), { type: "line", data: { labels, datasets }, options: { responsive: true, maintainAspectRatio: false, interaction: { mode: "index", intersect: false }, plugins: { legend: { position: "bottom" } }, scales: { x: { ticks: { maxTicksLimit: 8 }, grid: { display: false } }, y: { beginAtZero: true } } } });
  }
  function listenHistory(hours) {
    if (historyQuery && historyHandler) historyQuery.off("value", historyHandler);
    const since = new Date(Date.now() - hours * 3600000).toISOString();
    historyQuery = db.ref("agriculture_history").orderByChild("timestamp").startAt(since);
    historyHandler = snapshot => renderHistory(snapshot.val());
    historyQuery.on("value", historyHandler, error => { console.warn("History unavailable", error); renderHistory({}); });
  }
  listenHistory(24);
  $("range").addEventListener("change", event => listenHistory(Number(event.target.value)));
  $("exportHistory").addEventListener("click", () => {
    if(!currentHistory.length) return alert("No history is available to export.");
    const csv=["timestamp,temperature,humidity,soilMoisture,rainDetected",...currentHistory.map(row=>[row.timestamp,row.temperature,row.humidity,row.soilMoisture,row.rainDetected].map(value=>`"${String(value??"").replaceAll('"','""')}"`).join(","))].join("\n");
    const link=document.createElement("a"); link.href=URL.createObjectURL(new Blob([csv],{type:"text/csv"})); link.download=`smart-krishi-history-${new Date().toISOString().slice(0,10)}.csv`; link.click(); URL.revokeObjectURL(link.href);
  });

  function promptFor(action, body) {
    const snapshot = `Temperature: ${body.temperature} C, humidity: ${body.humidity}%, soil moisture: ${body.soilMoisture}%, rain detected: ${Boolean(body.rainDetected)}.`;
    const languageInstruction = body.language === "Auto" ? "Detect the language of the farmer's question and reply in that same language. If there is no question, reply in English." : `Reply only in ${body.language || "English"}.`;
    const safety = `${languageInstruction} Use simple farmer-friendly wording and preserve crop, chemical, and unit names accurately. Be concise and practical. Never invent live prices or forecasts. Recommend verifying costly decisions with a local agriculture officer.`;
    if (action === "crop") return `You are an Indian agronomist. ${snapshot} State: ${body.state}. Recommend 3 suitable crops with reasons, actions, and precautions. Mention missing factors such as season, soil pH, and nutrients. ${safety}`;
    if (action === "price") return `You are an Indian farm market advisor. Crop: ${body.crop}. Farmer state: ${body.state}. Today is ${new Date().toISOString().slice(0,10)}. Give an INDICATIVE price summary in Indian rupees per quintal using this exact structure: Estimated lower price; Estimated average price; Estimated upper price; likely higher-paying mandis or nearby markets; quality and grade factors; best selling and storage advice. Clearly label every numeric price as an estimate based on general market knowledge, never as a live quote. If you cannot reasonably estimate this crop, say so instead of inventing a number. End by telling the farmer to verify today's modal or average price on AGMARKNET, eNAM, or the local mandi before selling. ${safety}`;
    if (action === "irrigation") return `You are an irrigation advisor. ${snapshot} Give a clear water-now or wait recommendation, a short schedule, and safety notes. ${safety}`;
    return `You are Smart Krishi, a farming assistant. Current field readings: ${snapshot} Farmer asks: ${body.message}. ${safety}`;
  }
  async function askGemini(action, body) {
    const config = window.geminiConfig || {};
    if (!config.apiKey || config.apiKey === "PASTE_YOUR_GEMINI_API_KEY_HERE") throw new Error("Paste your Gemini API key in index.html");
    if (!config.apiKey.startsWith("AIza") && !config.apiKey.startsWith("AQ.")) throw new Error("Invalid Gemini key format. Use an AIza or AQ key from Google AI Studio.");
    const model = "gemini-3.5-flash-lite";
    const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`;
    const response = await fetch(endpoint, { method: "POST", headers: { "Content-Type": "application/json", "x-goog-api-key": config.apiKey }, body: JSON.stringify({ contents: [{ parts: [{ text: promptFor(action, body) }] }], generationConfig: { maxOutputTokens: 900 } }) });
    const data = await response.json();
    if (!response.ok) throw new Error(data.error?.message || "Gemini request failed");
    const answer = data.candidates?.[0]?.content?.parts?.map(part => part.text || "").join("").trim();
    if (!answer) throw new Error("Gemini returned no answer");
    return answer;
  }
  window.smartKrishiAsk = askGemini;
  window.smartKrishiSensors = () => ({...sensors});
  document.querySelectorAll("[data-action]").forEach(button => button.addEventListener("click", async () => {
    const action = button.dataset.action;
    if (action === "price" && !$("crop").value.trim()) { $("crop").focus(); $("answer").textContent="Enter a crop name to receive average price guidance."; return; }
    button.disabled = true;
    $("answer").textContent = "Thinking through your field data…";
    try { window.renderAiContent($("answer"), await askGemini(action, { ...sensors, state: $("state").value.trim(), crop: $("crop").value.trim(), language:$("language").value })); }
    catch (error) { $("answer").textContent = "Unable to get advice: " + error.message; }
    finally { button.disabled = false; }
  }));

  function toggleChat(open) {
    $("chat").classList.toggle("open", open);
    $("chat").setAttribute("aria-hidden", String(!open));
    if (open) $("chatInput").focus();
  }
  $("chatToggle").onclick = () => toggleChat(true);
  $("chatClose").onclick = () => toggleChat(false);
  function addMessage(role, text) {
    const node = document.createElement("div");
    node.className = `message ${role}`;
    node.textContent = text;
    $("messages").append(node);
    $("messages").scrollTop = $("messages").scrollHeight;
    return node;
  }
  $("chatForm").addEventListener("submit", async event => {
    event.preventDefault();
    const text = $("chatInput").value.trim();
    if (!text) return;
    $("chatInput").value = "";
    addMessage("user", text);
    const waiting = addMessage("ai", "Thinking…");
    try {
      await db.ref(`chat_history/${userId}`).push({ role: "user", message: text, timestamp: new Date().toISOString() });
      const answer = await askGemini("chat", { ...sensors, message: text, language:$("language").value });
      window.renderAiContent(waiting, answer);
      if($("speakReplies").checked && "speechSynthesis" in window){ speechSynthesis.cancel(); const speech=new SpeechSynthesisUtterance(answer); speech.lang=speechLanguages[$("language").value]||navigator.language||"en-IN"; speechSynthesis.speak(speech); }
      await db.ref(`chat_history/${userId}`).push({ role: "ai", message: answer, timestamp: new Date().toISOString() });
    } catch (error) {
      waiting.textContent = "Sorry, I couldn't answer: " + error.message;
    }
  });
  const Recognition=window.SpeechRecognition||window.webkitSpeechRecognition;
  if(Recognition){ const recognition=new Recognition(); recognition.interimResults=false; $("micButton").addEventListener("click",()=>{recognition.lang=speechLanguages[$("language").value]||navigator.language||"en-IN"; recognition.start(); $("micButton").textContent="Listening…";}); recognition.onresult=event=>{$("chatInput").value=event.results[0][0].transcript;}; recognition.onend=()=>$("micButton").textContent="🎙 Voice"; recognition.onerror=()=>$("micButton").textContent="🎙 Voice"; }
  else { $("micButton").disabled=true; $("micButton").title="Voice input is not supported in this browser"; }
})();

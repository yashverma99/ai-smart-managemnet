import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Activity,
  ArrowUpRight,
  Check,
  ChevronRight,
  CircleAlert,
  Droplets,
  Gauge,
  Leaf,
  RotateCcw,
  ShieldCheck,
  SlidersHorizontal,
  Sparkles,
  Waves,
  Wrench,
} from "lucide-react";
import {
  Bar,
  CartesianGrid,
  ComposedChart,
  Line,
  LineChart,
  ReferenceLine,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";

const API_BASE = import.meta.env.VITE_API_BASE_URL ?? "http://localhost:8000";
const BASELINE = { residents: 100, inlet_turbidity: 133, inlet_ph: 7.2, filter_days_used: 10 };
const PIPELINE = [
  {
    title: "Collect",
    caption: "Greywater only",
    icon: Droplets,
    explanation: "Shower, bathroom sink, and laundry water is collected in a separate raw-water tank.",
    purpose: "Keeping greywater separate avoids mixing it with toilet wastewater.",
    reading: (telemetry) => `${number(telemetry?.raw_tank_pct, 0)}%`,
    readingLabel: "RAW TANK LEVEL",
  },
  {
    title: "Screen",
    caption: "Mesh + settling",
    icon: Waves,
    explanation: "A coarse mesh catches hair, lint, and larger particles before they reach the filter.",
    purpose: "Removing solids early helps prevent downstream media from clogging.",
    reading: (_, config) => `${number(config.inlet_turbidity, 1)} NTU`,
    readingLabel: "INLET TURBIDITY",
  },
  {
    title: "Filter",
    caption: "Gravel + fine sand",
    icon: Gauge,
    explanation: "Water passes through graded gravel and fine sand, which trap suspended particles.",
    purpose: "Layered media reduces cloudiness and protects the polishing stage.",
    reading: (telemetry) => `${number(telemetry?.filter_health_pct, 0)}%`,
    readingLabel: "MEDIA HEALTH",
  },
  {
    title: "Polish",
    caption: "Activated carbon",
    icon: Sparkles,
    explanation: "Activated carbon adsorbs some dissolved compounds that can affect odour and appearance.",
    purpose: "This polishing step complements filtration; it is not a disinfection step.",
    reading: () => "CARBON BED",
    readingLabel: "POLISHING MEDIA",
  },
  {
    title: "Verify",
    caption: "pH + turbidity",
    icon: ShieldCheck,
    explanation: "The outlet is checked against the configured pH and turbidity limits before it can be reused.",
    purpose: "If either reading is outside limits, the automatic valve diverts water to the safety drain.",
    reading: (telemetry) => telemetry ? (telemetry.is_safe ? "PASS" : "DIVERT") : "—",
    readingLabel: "QUALITY CHECK",
  },
  {
    title: "Reuse",
    caption: "Safe non-potable",
    icon: Leaf,
    explanation: "Water that passes the checks is stored for non-potable uses such as garden irrigation and toilet flushing.",
    purpose: "This is not drinking water; lab testing and validated disinfection are still required.",
    reading: (telemetry) => `${number(telemetry?.reuse_tank_pct, 0)}%`,
    readingLabel: "REUSE TANK LEVEL",
  },
];
const EXPERIMENT_PROTOCOL = [
  {
    title: "Baseline sample",
    condition: "133 NTU · pH 7.2 · media 10 d",
    config: BASELINE,
    durationMs: 4500,
  },
  {
    title: "Detergent challenge",
    condition: "245 NTU · pH 8.9",
    config: { ...BASELINE, inlet_turbidity: 245, inlet_ph: 8.9 },
    durationMs: 5000,
  },
  {
    title: "Clogged media test",
    condition: "Filter media age · 72 d",
    config: { ...BASELINE, filter_days_used: 72 },
    durationMs: 5000,
  },
  {
    title: "Recovery sample",
    condition: "Flush · restore baseline",
    config: BASELINE,
    durationMs: 4500,
  },
];

const number = (value, digits = 0) =>
  Number.isFinite(Number(value)) ? Number(value).toLocaleString("en-US", { maximumFractionDigits: digits }) : "—";

function App() {
  const [config, setConfig] = useState(BASELINE);
  const [telemetry, setTelemetry] = useState(null);
  const [history, setHistory] = useState([]);
  const [alerts, setAlerts] = useState([]);
  const [selectedPipelineStageIndex, setSelectedPipelineStageIndex] = useState(0);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const configureTimer = useRef(null);
  const experimentTimer = useRef(null);
  const experimentToken = useRef(0);
  const [experimentRun, setExperimentRun] = useState({
    status: "ready",
    phaseIndex: -1,
    phaseStartedAt: null,
    startedAt: null,
  });
  const [experimentSamples, setExperimentSamples] = useState([]);
  const [clock, setClock] = useState(Date.now());

  const fetchTelemetry = useCallback(async () => {
    try {
      const response = await fetch(`${API_BASE}/api/telemetry`);
      if (!response.ok) throw new Error(`Telemetry request failed (${response.status})`);
      const data = await response.json();
      setTelemetry(data);
      setHistory(data.history ?? []);
      setAlerts(data.alert_feed ?? []);
      setConfig(data.config ?? BASELINE);
      setError("");
    } catch (requestError) {
      setError(requestError instanceof Error ? requestError.message : "Could not connect to the simulator.");
    }
  }, []);

  useEffect(() => {
    fetchTelemetry();
    const timer = window.setInterval(fetchTelemetry, 2000);
    return () => {
      window.clearInterval(timer);
      window.clearTimeout(configureTimer.current);
      window.clearTimeout(experimentTimer.current);
    };
  }, [fetchTelemetry]);

  useEffect(() => {
    if (experimentRun.status !== "running") return undefined;
    const timer = window.setInterval(() => setClock(Date.now()), 250);
    return () => window.clearInterval(timer);
  }, [experimentRun.status]);

  const configure = useCallback(async (nextConfig) => {
    setConfig(nextConfig);
    setBusy(true);
    try {
      const response = await fetch(`${API_BASE}/api/configure`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(nextConfig),
      });
      if (!response.ok) {
        const detail = await response.json().catch(() => null);
        throw new Error(detail?.detail?.[0]?.msg ?? `Configuration failed (${response.status})`);
      }
      const data = await response.json();
      setTelemetry(data.telemetry);
      setHistory(data.telemetry.history ?? []);
      setAlerts(data.telemetry.alerts ?? []);
      setError("");
      return data.telemetry;
    } catch (requestError) {
      setError(requestError instanceof Error ? requestError.message : "Could not update simulator configuration.");
      return null;
    } finally {
      setBusy(false);
    }
  }, []);

  const cancelExperiment = useCallback((status = "stopped") => {
    window.clearTimeout(experimentTimer.current);
    experimentToken.current += 1;
    setExperimentRun((current) =>
      current.status === "running" ? { ...current, status } : current,
    );
  }, []);

  const runExperiment = useCallback(async () => {
    if (busy) return;
    window.clearTimeout(experimentTimer.current);
    const token = experimentToken.current + 1;
    experimentToken.current = token;
    const startedAt = Date.now();
    setExperimentSamples([]);

    const runPhase = async (phaseIndex) => {
      if (experimentToken.current !== token) return;
      if (phaseIndex >= EXPERIMENT_PROTOCOL.length) {
        setExperimentRun((current) => ({ ...current, status: "complete" }));
        return;
      }

      const phase = EXPERIMENT_PROTOCOL[phaseIndex];
      const phaseStartedAt = Date.now();
      setExperimentRun({ status: "running", phaseIndex, phaseStartedAt, startedAt });
      const reading = await configure(phase.config);
      if (experimentToken.current !== token) return;
      if (!reading) {
        setExperimentRun((current) => ({ ...current, status: "error" }));
        return;
      }

      setExperimentSamples((samples) => [
        ...samples,
        {
          sample: String(phaseIndex + 1).padStart(2, "0"),
          phase: phase.title,
          timestamp: reading.timestamp,
          turbidity: reading.outlet_turbidity,
          ph: reading.outlet_ph,
          valve: reading.valve_status,
          safe: reading.is_safe,
        },
      ]);
      experimentTimer.current = window.setTimeout(
        () => runPhase(phaseIndex + 1),
        phase.durationMs,
      );
    };

    await runPhase(0);
  }, [busy, configure]);

  const updateSetting = (key, value) => {
    cancelExperiment();
    const next = { ...config, [key]: value };
    setConfig(next);
    window.clearTimeout(configureTimer.current);
    configureTimer.current = window.setTimeout(() => configure(next), 180);
  };

  const chartHistory = useMemo(() => history.slice(-18), [history]);
  const safe = telemetry?.is_safe === true;
  const forecast = telemetry?.forecast ?? [];
  const criticalCount = alerts.filter((alert) => alert.severity === "critical").length;
  const activePhase = EXPERIMENT_PROTOCOL[experimentRun.phaseIndex];
  const selectedPipelineStage = PIPELINE[selectedPipelineStageIndex];
  const phaseProgress = experimentRun.status === "running" && activePhase
    ? Math.min(100, ((clock - experimentRun.phaseStartedAt) / activePhase.durationMs) * 100)
    : 0;
  const runCode = experimentRun.startedAt
    ? `SIM-${new Date(experimentRun.startedAt).toISOString().slice(2, 19).replace(/[-T:]/g, "")}`
    : "READY";

  const reset = () => {
    cancelExperiment("reset");
    setExperimentSamples([]);
    setExperimentRun({ status: "ready", phaseIndex: -1, phaseStartedAt: null, startedAt: null });
    configure(BASELINE);
  };
  const detergentSpike = () => {
    cancelExperiment();
    configure({ ...config, inlet_turbidity: 245, inlet_ph: 8.9 });
  };
  const cloggedFilter = () => {
    cancelExperiment();
    configure({ ...config, filter_days_used: 72 });
  };

  const setSlider = (key, value) => {
    const intFields = ["residents", "filter_days_used"];
    updateSetting(key, intFields.includes(key) ? Number.parseInt(value, 10) : Number.parseFloat(value));
  };

  return (
    <main className="dashboard-shell">
      <header className="topbar">
        <div className="brand-lockup">
          <div className="brand-mark"><Droplets size={23} strokeWidth={2.2} /></div>
          <div>
            <h1>RE-GREEN WATER <span>— DIGITAL TWIN <b>v1.0</b></span></h1>
            <p>SMART CITY INNOVATION CHALLENGE 2026 <i /> TEAM ETERNALS · NILANJAN SAHA, PRINCE KUMAR, YASH VERMA</p>
          </div>
        </div>
        <div className="top-actions">
          <div className="live-pill"><span className="pulse-dot" /> LIVE TELEMETRY ACTIVE</div>
          <button className="button button-quiet" onClick={reset} disabled={busy}><RotateCcw size={14} /> Reset baseline</button>
        </div>
      </header>

      {error && <div className="connection-banner"><CircleAlert size={16} /> {error}. Start the FastAPI server to restore live data.</div>}

      <section className="intro-row">
        <div><p className="eyebrow">GREYWATER REUSE · LIVE SYSTEM OVERVIEW</p><h2>Every drop, <span>twice.</span></h2></div>
        <div className="updated-note"><span className="status-dot" /> Simulator refreshes every 2 seconds <b>·</b> {telemetry?.timestamp ? new Date(telemetry.timestamp).toLocaleTimeString() : "Connecting…"}</div>
      </section>

      <section className="kpi-grid" aria-label="Live key performance indicators">
        <article className="kpi-card">
          <div className="card-heading"><span>FRESHWATER DISPLACED</span><Droplets size={16} /></div>
          <div className="kpi-value">{number(telemetry?.daily_recoverable_L)} <small>L/day</small></div>
          <div className="kpi-foot"><span className="positive"><ArrowUpRight size={13} /> 60% recovery</span><span>{number(telemetry?.monthly_displaced_L)} L / month</span></div>
          <div className="mini-track"><i style={{ width: "60%" }} /></div>
        </article>
        <article className="kpi-card">
          <div className="card-heading"><span>OUTLET WATER QUALITY</span><Activity size={16} /></div>
          <div className="kpi-value">{number(telemetry?.outlet_turbidity, 1)} <small>NTU</small><span className={`quality-tag ${safe ? "tag-safe" : "tag-danger"}`}>{safe ? "WITHIN LIMIT" : "OUT OF LIMIT"}</span></div>
          <div className="kpi-foot"><span>pH <b>{number(telemetry?.outlet_ph, 2)}</b></span><span><b>{number(telemetry?.turbidity_reduction_pct, 1)}%</b> turbidity reduction</span></div>
          <div className="kpi-progress"><i className={safe ? "" : "danger-fill"} style={{ width: `${Math.min(100, (telemetry?.outlet_turbidity ?? 0) / 30 * 100)}%` }} /></div>
        </article>
        <article className={`kpi-card valve-card ${safe ? "valve-safe" : "valve-danger"}`}>
          <div className="card-heading"><span>SOLENOID DIVERTER VALVE</span><Waves size={16} /></div>
          <div className="valve-indicator"><span className="valve-light" /><strong>{telemetry?.valve_status ?? "CONNECTING"}</strong></div>
          <div className="kpi-foot"><span>{safe ? "Routing to reuse tank" : "Protective drain diversion"}</span><span className={safe ? "positive" : "negative"}>{safe ? "SAFE" : telemetry ? "DIVERTED" : "—"}</span></div>
        </article>
        <article className="kpi-card">
          <div className="card-heading"><span>FILTER MEDIA HEALTH</span><Gauge size={16} /></div>
          <div className="kpi-value">{number(telemetry?.filter_health_pct, 1)}<small>%</small><span className={`health-label ${(telemetry?.filter_health_pct ?? 100) < 50 ? "health-low" : ""}`}>{(telemetry?.filter_health_pct ?? 100) < 50 ? "SERVICE NOW" : "OPERATIONAL"}</span></div>
          <div className="kpi-foot"><span>Sand + activated carbon</span><span>{number(config.filter_days_used)} days used</span></div>
          <div className="kpi-progress"><i className={(telemetry?.filter_health_pct ?? 100) < 50 ? "danger-fill" : ""} style={{ width: `${telemetry?.filter_health_pct ?? 0}%` }} /></div>
        </article>
      </section>

      <section className="panel experiment-panel" aria-label="Guided simulated experiment">
        <div className="experiment-header">
          <div>
            <p className="eyebrow">CONTROLLED PROTOCOL · SYNTHETIC SENSOR DATA</p>
            <h3>Guided experiment run <span>NO PHYSICAL SENSORS</span></h3>
            <p className="experiment-description">Watch the treatment line respond to a baseline sample, contamination challenge, filter wear, and recovery.</p>
          </div>
          <div className="experiment-actions">
            <span className={`experiment-status status-${experimentRun.status}`}>
              <i /> {experimentRun.status === "running" ? "RUN IN PROGRESS" : experimentRun.status === "complete" ? "RUN COMPLETE" : experimentRun.status === "error" ? "RUN FAILED" : experimentRun.status === "stopped" ? "RUN STOPPED" : experimentRun.status === "reset" ? "BASELINE RESET" : "READY TO RUN"}
            </span>
            {experimentRun.status === "running" ? (
              <button className="button button-stop" onClick={() => cancelExperiment()}><span className="stop-square" /> Stop run</button>
            ) : (
              <button className="button button-run" onClick={runExperiment} disabled={busy || Boolean(error)}><Activity size={14} /> Run experiment</button>
            )}
          </div>
        </div>

        <div className="protocol-steps">
          {EXPERIMENT_PROTOCOL.map((phase, index) => {
            const completed = experimentSamples.some((sample) => sample.sample === String(index + 1).padStart(2, "0"));
            const current = experimentRun.status === "running" && experimentRun.phaseIndex === index;
            return <div className={`protocol-step ${completed ? "protocol-complete" : ""} ${current ? "protocol-active" : ""}`} key={phase.title}>
              <div className="protocol-step-top"><span className="protocol-index">{completed ? <Check size={12} /> : `0${index + 1}`}</span><span className="protocol-marker">{completed ? "RECORDED" : current ? "SAMPLING" : "QUEUED"}</span></div>
              <strong>{phase.title}</strong>
              <span className="protocol-condition">{phase.condition}</span>
              <div className="protocol-progress"><i style={{ width: current ? `${phaseProgress}%` : completed ? "100%" : "0%" }} /></div>
            </div>;
          })}
        </div>

        <div className="apparatus-shell">
          <div className="apparatus-caption">
            <span>SIMULATED PILOT LOOP</span>
            <span><i className="apparatus-live-dot" /> {experimentRun.status === "running" ? "PROTOCOL FLOW ACTIVE" : "LIVE TWIN · 2s UPDATE"}</span>
          </div>
          <div className="apparatus-scroll">
            <TreatmentSchematic
              telemetry={telemetry}
              isRunning={experimentRun.status === "running"}
              selectedStage={selectedPipelineStageIndex}
            />
          </div>
        </div>

        <div className="experiment-readout">
          <div><span>SIMULATION RUN ID</span><strong>{runCode}</strong></div>
          <div><span>ACTIVE PROTOCOL</span><strong>{activePhase?.title ?? (experimentRun.status === "complete" ? "All phases complete" : "Awaiting start")}</strong></div>
          <div><span>LAST OUTLET SAMPLE</span><strong>{experimentSamples.length ? `${number(experimentSamples[experimentSamples.length - 1].turbidity, 1)} NTU · pH ${number(experimentSamples[experimentSamples.length - 1].ph, 2)}` : "No sample recorded"}</strong></div>
          <div><span>DIVERSION RESPONSE</span><strong className={experimentSamples.length && !experimentSamples[experimentSamples.length - 1].safe ? "negative" : "positive"}>{experimentSamples.length ? experimentSamples[experimentSamples.length - 1].valve : "Waiting for run"}</strong></div>
        </div>

        {experimentSamples.length > 0 && <div className="sample-log" aria-live="polite">
          {experimentSamples.map((sample) => <div className="sample-row" key={`${runCode}-${sample.sample}`}>
            <span className="sample-id">SAMPLE {sample.sample}</span>
            <span className="sample-name">{sample.phase}</span>
            <span>{number(sample.turbidity, 1)} NTU</span>
            <span>pH {number(sample.ph, 2)}</span>
            <span className={sample.safe ? "sample-safe" : "sample-diverted"}>{sample.safe ? "PASS · REUSE" : "FAIL · DIVERT"}</span>
            <time>{new Date(sample.timestamp).toLocaleTimeString()}</time>
          </div>)}
        </div>}
      </section>

      <section className="panel pipeline-panel">
        <div className="section-title"><div><p className="eyebrow">TREATMENT WORKFLOW</p><h3>Six-stage treatment pipeline</h3></div><div className="pipeline-note"><span className="status-dot" /> Digital twin · zero-hardware mode</div></div>
        <div className="pipeline-flow">
          {PIPELINE.map((stage, index) => {
            const Icon = stage.icon;
            const stageFailed = !safe && index >= 4;
            return <button
              type="button"
              className={`pipeline-stage ${stageFailed ? "stage-failed" : ""} ${selectedPipelineStageIndex === index ? "stage-selected" : ""}`}
              key={stage.title}
              aria-pressed={selectedPipelineStageIndex === index}
              aria-label={`Show ${stage.title} stage details`}
              onClick={() => setSelectedPipelineStageIndex(index)}
            >
              <div className="stage-icon">{stageFailed ? <CircleAlert size={17} /> : index < 4 ? <Check size={17} /> : <Icon size={17} />}</div>
              <div className="stage-copy"><strong><em>{index + 1}.</em> {stage.title}</strong><span>{stage.caption}</span></div>
              {index < PIPELINE.length - 1 && <ChevronRight className="stage-arrow" size={16} />}
            </button>;
          })}
        </div>
        <div className="pipeline-explainer" aria-live="polite">
          <div className="explainer-icon"><selectedPipelineStage.icon size={19} /></div>
          <div className="explainer-copy">
            <span className="explainer-kicker">STEP {String(selectedPipelineStageIndex + 1).padStart(2, "0")} · {selectedPipelineStage.title.toUpperCase()}</span>
            <p>{selectedPipelineStage.explanation}</p>
            <small>{selectedPipelineStage.purpose}</small>
          </div>
          <div className="explainer-reading">
            <span>{selectedPipelineStage.readingLabel}</span>
            <strong>{selectedPipelineStage.reading(telemetry, config)}</strong>
          </div>
        </div>
      </section>

      <section className="main-grid">
        <article className="panel control-panel">
          <div className="section-title"><div><p className="eyebrow">JUDGE DEMO CONTROLS</p><h3>Simulation parameters</h3></div><SlidersHorizontal size={17} /></div>
          <SliderControl label="Building residents" value={config.residents} min={10} max={500} step={10} unit="people" onChange={(value) => setSlider("residents", value)} />
          <SliderControl label="Inlet turbidity" value={config.inlet_turbidity} min={50} max={300} step={1} unit="NTU" onChange={(value) => setSlider("inlet_turbidity", value)} />
          <SliderControl label="Inlet pH" value={config.inlet_ph} min={5} max={10} step={0.1} unit="pH" onChange={(value) => setSlider("inlet_ph", value)} />
          <SliderControl label="Filter media age" value={config.filter_days_used} min={1} max={90} step={1} unit="days" onChange={(value) => setSlider("filter_days_used", value)} />
          <div className="preset-label">ONE-CLICK SCENARIOS</div>
          <div className="preset-buttons">
            <button className="button button-alert" onClick={detergentSpike} disabled={busy}><Waves size={14} /> Simulate detergent spike</button>
            <button className="button button-warning" onClick={cloggedFilter} disabled={busy}><Wrench size={14} /> Simulate clogged filter</button>
          </div>
          {busy && <div className="saving-indicator"><span className="pulse-dot" /> Updating simulation…</div>}
        </article>

        <article className="panel tanks-panel">
          <div className="section-title"><div><p className="eyebrow">STORAGE MONITOR</p><h3>Tank levels</h3></div><Droplets size={17} /></div>
          <TankGauge title="RAW GREYWATER COLLECTION" value={telemetry?.raw_tank_pct ?? 0} tone="blue" sub="Collection · bathroom, shower, laundry" />
          <TankGauge title="TREATED NON-POTABLE REUSE" value={telemetry?.reuse_tank_pct ?? 0} tone="green" sub={safe ? "Available for reuse" : "Inflow paused · water diverted"} />
          <div className="daily-stats">
            <div><span>DAILY GENERATION</span><strong>{number(telemetry?.daily_generated_L)} <small>L</small></strong></div>
            <div><span>NON-POTABLE DEMAND</span><strong>{number(telemetry?.non_potable_demand_L)} <small>L/day</small></strong></div>
          </div>
          <div className="demand-hint"><Leaf size={13} /> Estimated demand: 20 L / resident / day</div>
        </article>

        <article className="panel chart-panel quality-chart">
          <div className="section-title"><div><p className="eyebrow">LIVE SENSOR STREAM</p><h3>Inlet vs. outlet turbidity</h3></div><div className="chart-legend"><span><i className="legend-inlet" /> Inlet</span><span><i className="legend-outlet" /> Outlet</span></div></div>
          <div className="chart-wrap">
            <ResponsiveContainer width="100%" height="100%">
              <LineChart data={chartHistory} margin={{ top: 10, right: 8, left: -12, bottom: 0 }}>
                <CartesianGrid stroke="#1b2b26" strokeDasharray="3 5" vertical={false} />
                <XAxis dataKey="timestamp" tickFormatter={(value) => new Date(value).toLocaleTimeString([], { minute: "2-digit", second: "2-digit" })} tick={{ fill: "#71847c", fontSize: 10 }} axisLine={false} tickLine={false} minTickGap={24} />
                <YAxis tick={{ fill: "#71847c", fontSize: 10 }} axisLine={false} tickLine={false} width={43} />
                <Tooltip content={<ChartTooltip />} />
                <ReferenceLine y={30} stroke="#f87171" strokeDasharray="5 5" label={{ value: "30 NTU LIMIT", fill: "#f87171", fontSize: 9, position: "insideTopRight" }} />
                <Line type="monotone" dataKey="inlet_turbidity" name="Inlet" stroke="#52b8e9" strokeWidth={2} dot={false} isAnimationActive={false} />
                <Line type="monotone" dataKey="outlet_turbidity" name="Outlet" stroke="#68e5a5" strokeWidth={2.4} dot={false} isAnimationActive={false} />
              </LineChart>
            </ResponsiveContainer>
          </div>
          <div className="chart-footnote"><span><i className="legend-limit" /> Outlet safety threshold · ≤30 NTU</span><span>Refresh interval 2s</span></div>
        </article>

        <article className="panel chart-panel forecast-chart">
          <div className="section-title"><div><p className="eyebrow">FIRST-PRINCIPLES AI · OLS</p><h3>7-day supply &amp; demand forecast</h3></div><div className="forecast-badge"><Sparkles size={12} /> LINEAR REGRESSION</div></div>
          <div className="chart-wrap">
            <ResponsiveContainer width="100%" height="100%">
              <ComposedChart data={forecast} margin={{ top: 10, right: 8, left: -12, bottom: 0 }}>
                <CartesianGrid stroke="#1b2b26" strokeDasharray="3 5" vertical={false} />
                <XAxis dataKey="day" tick={{ fill: "#71847c", fontSize: 10 }} axisLine={false} tickLine={false} />
                <YAxis tick={{ fill: "#71847c", fontSize: 10 }} axisLine={false} tickLine={false} width={43} />
                <Tooltip content={<ForecastTooltip />} />
                <Bar dataKey="recoverable_reuse_L" name="Recoverable supply" fill="#68e5a5" radius={[4, 4, 0, 0]} barSize={19} />
                <Line type="monotone" dataKey="non_potable_demand_L" name="Reuse demand" stroke="#7ab8f5" strokeWidth={2} dot={{ r: 2, fill: "#7ab8f5" }} />
              </ComposedChart>
            </ResponsiveContainer>
          </div>
          <div className="chart-footnote"><span><i className="legend-outlet" /> Recoverable supply</span><span><i className="legend-demand" /> Non-potable demand</span><span>Model fit: 14 synthetic days</span></div>
        </article>

        <article className="panel alert-panel">
          <div className="section-title"><div><p className="eyebrow">SYSTEM EVENT STREAM</p><h3>Live system alerts</h3></div><span className={`alert-count ${criticalCount ? "count-critical" : ""}`}>{criticalCount ? `${criticalCount} CRITICAL` : "ALL CLEAR"}</span></div>
          <div className="alert-list">
            {alerts.length === 0 ? <div className="empty-alert"><ShieldCheck size={18} /><span>No active alerts. Treatment is operating within configured limits.</span></div> : alerts.slice(0, 4).map((alert, index) => <div className={`alert-item ${alert.severity}`} key={`${alert.message}-${index}`}>
              <div className="alert-icon">{alert.severity === "critical" ? <CircleAlert size={15} /> : <Wrench size={15} />}</div>
              <div><strong>{alert.severity === "critical" ? "SAFETY DIVERSION" : "MAINTENANCE"}</strong><p>{alert.message}</p></div>
              <time>{telemetry?.timestamp ? new Date(telemetry.timestamp).toLocaleTimeString() : "—"}</time>
            </div>)}
          </div>
          <div className="alert-bottom"><span className="status-dot" /> Monitoring pH · turbidity · media age</div>
        </article>
      </section>

      <section className="panel benchmark-panel">
        <div className="benchmark-heading"><div><span className="benchmark-icon"><Activity size={16} /></span><div><p className="eyebrow">VALIDATION REFERENCE · NOT LIVE SIMULATION</p><h3>Nagpur study pilot benchmark</h3></div></div><span className="reference-chip">REFERENCE DATA</span></div>
        <div className="benchmark-metrics">
          <BenchmarkMetric label="TSS" input="216" output="12" unit="mg/L" reduction="94.44%" />
          <BenchmarkMetric label="COD" input="831.6" output="116.5" unit="mg/L" reduction="85.98%" />
          <BenchmarkMetric label="TURBIDITY" input="133" output="28" unit="NTU" reduction="78.94%" />
          <div className="benchmark-context"><span>LIVE SCENARIO</span><strong>{number(config.residents)} residents</strong><small>36 L/person/day · 65–70% of household potable water</small></div>
        </div>
      </section>

      <footer className="compliance-footer">
        <div className="footer-note"><ShieldCheck size={17} /><p><strong>SAFETY &amp; COMPLIANCE</strong><span>Note: Basic IoT sensors (pH, turbidity, flow) validate operational thresholds for non-potable reuse; periodic lab testing and validated disinfection are required for microbiological safety.</span></p></div>
        <div className="footer-team">SMART CITY INNOVATION CHALLENGE 2026 <span>·</span> TEAM ETERNALS</div>
      </footer>
    </main>
  );
}

function ExperimentApparatus({ telemetry, isRunning }) {
  const safe = telemetry?.is_safe === true;
  return <div className={`apparatus-flow ${isRunning ? "apparatus-running" : ""} ${safe ? "apparatus-route-reuse" : "apparatus-route-drain"}`}>
    <SampleBottle
      id="raw"
      type="raw"
      title="RAW INLET"
      value={`${number(telemetry?.inlet_turbidity, 1)} NTU`}
      detail={`pH ${number(telemetry?.inlet_ph, 2)}`}
      fill={telemetry?.raw_tank_pct ?? 52}
    />
    <FlowConnector label="SCREEN" />
    <div className="apparatus-station filter-station">
      <span className="station-title">MEDIA FILTER</span>
      <div className="filter-column" role="img" aria-label="Layered filter column with activated carbon, fine sand, and gravel">
        <span className="filter-cap" />
        <div className="filter-media">
          <i className="media-carbon" /><i className="media-sand" /><i className="media-gravel" />
        </div>
        <span className="filter-drip drip-one" /><span className="filter-drip drip-two" />
        <span className="filter-outlet" />
      </div>
      <span className="station-reading">CARBON · SAND · GRAVEL</span>
      <span className="station-subreading">{number(telemetry?.filter_health_pct, 0)}% media health</span>
    </div>
    <FlowConnector label="POLISH" />
    <SampleBottle
      id="treated"
      type={safe ? "clean" : "unsafe"}
      title="OUTLET SAMPLE"
      value={`${number(telemetry?.outlet_turbidity, 1)} NTU`}
      detail={`pH ${number(telemetry?.outlet_ph, 2)}`}
      fill={safe ? 67 : 39}
    />
    <FlowConnector label="AUTO VALVE" />
    <div className="apparatus-station valve-station">
      <span className="station-title">DIVERTER</span>
      <div className={`demo-valve ${safe ? "demo-valve-safe" : "demo-valve-drain"}`} role="img" aria-label={safe ? "Valve routing to reuse" : "Valve routing to drain"}>
        <span /><i />
      </div>
      <span className={`valve-route-label ${safe ? "route-safe" : "route-drain"}`}>{safe ? "TO REUSE" : "TO DRAIN"}</span>
      <span className="station-subreading">AUTOMATIC · pH + NTU</span>
    </div>
    <div className="apparatus-station destination-station">
      <span className="station-title">DISCHARGE</span>
      <div className={`destination-target reuse-target ${safe ? "target-active" : ""}`}>
        <span className="target-pipe" />
        <div className="mini-tank"><i style={{ height: `${telemetry?.reuse_tank_pct ?? 0}%` }} /></div>
        <div><strong>REUSE TANK</strong><small>{number(telemetry?.reuse_tank_pct, 0)}% · {safe ? "FILLING" : "ISOLATED"}</small></div>
      </div>
      <div className={`destination-target drain-target ${!safe ? "target-active" : ""}`}>
        <span className="target-pipe" />
        <div className="drain-grate"><i /><i /><i /></div>
        <div><strong>SAFETY DRAIN</strong><small>{safe ? "STANDBY" : "ACTIVE · DIVERTED"}</small></div>
      </div>
    </div>
  </div>;
}

function SampleBottle({ id, type, title, value, detail, fill }) {
  const liquidHeight = Math.max(12, Math.min(54, 54 * fill / 100));
  const liquidTop = 103 - liquidHeight;
  return <div className={`apparatus-station bottle-station bottle-${type}`}>
    <span className="station-title">{title}</span>
    <svg className="sample-bottle" viewBox="0 0 84 116" role="img" aria-label={`${title} simulated sample bottle`}>
      <defs>
        <linearGradient id={`glass-${id}`} x1="0" x2="1">
          <stop offset="0" stopColor="#d7f4e4" stopOpacity=".05" />
          <stop offset=".48" stopColor="#d7f4e4" stopOpacity=".15" />
          <stop offset="1" stopColor="#d7f4e4" stopOpacity=".035" />
        </linearGradient>
        <clipPath id={`bottle-clip-${id}`}>
          <path d="M31 8h22v16l11 14v56q0 9-9 9H29q-9 0-9-9V38l11-14z" />
        </clipPath>
      </defs>
      <g clipPath={`url(#bottle-clip-${id})`}>
        <rect className="bottle-liquid" x="20" y={liquidTop} width="44" height={liquidHeight + 4} />
        <path className="bottle-wave" d={`M20 ${liquidTop}q11-4 22 0t22 0v7H20z`} />
        <circle className="bottle-bubble bubble-a" cx="32" cy={Math.min(92, liquidTop + 20)} r="2" />
        <circle className="bottle-bubble bubble-b" cx="48" cy={Math.min(92, liquidTop + 32)} r="1.5" />
      </g>
      <path d="M31 8h22v16l11 14v56q0 9-9 9H29q-9 0-9-9V38l11-14z" fill={`url(#glass-${id})`} stroke="#bce3ce" strokeOpacity=".78" strokeWidth="1.6" />
      <path d="M30 8h24v7H30z" fill="#bce3ce" fillOpacity=".14" stroke="#bce3ce" strokeOpacity=".66" strokeWidth="1.2" />
      <path d="M27 48v41m6-36h4m-4 9h3m-3 9h4m-4 9h3" stroke="#d2eadb" strokeOpacity=".48" strokeWidth="1" />
      <path d="M24 99q0 3 6 3h23q6 0 6-3" fill="none" stroke="#d5efdf" strokeOpacity=".7" strokeWidth="1" />
    </svg>
    <strong className="station-reading">{value}</strong>
    <span className="station-subreading">{detail}</span>
  </div>;
}

function FlowConnector({ label }) {
  return <div className="flow-connector" aria-hidden="true">
    <span className="flow-pipe"><i /></span>
    <span className="flow-arrow">›</span>
    <small>{label}</small>
  </div>;
}

function TreatmentSchematic({ telemetry, isRunning, selectedStage }) {
  const safe = telemetry?.is_safe === true;
  const rawHeight = 78 * (telemetry?.raw_tank_pct ?? 0) / 100;
  const reuseHeight = 54 * (telemetry?.reuse_tank_pct ?? 0) / 100;
  const flowDuration = isRunning ? "2.4s" : "5s";

  return <svg
    className={`treatment-schematic ${isRunning ? "schematic-running" : ""} ${safe ? "schematic-safe" : "schematic-diverted"}`}
    viewBox="0 0 1200 360"
    role="img"
    aria-labelledby="treatment-schematic-title treatment-schematic-description"
  >
    <title id="treatment-schematic-title">RE-GREEN WATER 3D-style treatment plant model</title>
    <desc id="treatment-schematic-description">An interactive, dimensional process model shows greywater moving from collection through screening, gravel and sand filtration, activated carbon polishing, pH and turbidity verification, and an automatic diverter that routes safe water to reuse or unsafe water to a drain.</desc>
    <defs>
      <pattern id="treatment-grid" width="24" height="24" patternUnits="userSpaceOnUse">
        <path d="M24 0H0V24" fill="none" stroke="#1a3025" strokeOpacity=".36" strokeWidth="1" />
      </pattern>
      <linearGradient id="glass-surface" x1="0" x2="1">
        <stop offset="0" stopColor="#c9edd5" stopOpacity=".04" />
        <stop offset=".5" stopColor="#c9edd5" stopOpacity=".16" />
        <stop offset="1" stopColor="#c9edd5" stopOpacity=".04" />
      </linearGradient>
      <linearGradient id="raw-greywater" x1="0" y1="0" x2="0" y2="1">
        <stop offset="0" stopColor="#cfb16d" stopOpacity=".8" />
        <stop offset="1" stopColor="#836a3f" stopOpacity=".9" />
      </linearGradient>
      <linearGradient id="reuse-water" x1="0" y1="0" x2="0" y2="1">
        <stop offset="0" stopColor="#8beeb3" stopOpacity=".9" />
        <stop offset="1" stopColor="#258456" stopOpacity=".9" />
      </linearGradient>
      <clipPath id="raw-tank-interior"><path d="M49 138h101v82q0 10-10 10H59q-10 0-10-10z" /></clipPath>
      <clipPath id="reuse-tank-interior"><path d="M1014 109h91v54q0 8-8 8h-75q-8 0-8-8z" /></clipPath>
    </defs>

    <rect width="1200" height="360" rx="8" fill="#08130f" />
    <rect width="1200" height="360" rx="8" fill="url(#treatment-grid)" />
    <g className="process-panels">
      <rect x="17" y="39" width="165" height="270" rx="11" />
      <rect x="187" y="39" width="162" height="270" rx="11" />
      <rect x="354" y="39" width="162" height="270" rx="11" />
      <rect x="521" y="39" width="147" height="270" rx="11" />
      <rect x="673" y="39" width="170" height="270" rx="11" />
      <rect x="848" y="39" width="101" height="270" rx="11" />
      <rect x="954" y="39" width="232" height="295" rx="11" />
    </g>
    <text className="schematic-console" x="22" y="24">GREYWATER RECLAMATION · 3D-STYLE PROCESS MODEL</text>
    <text className="schematic-console" x="1178" y="24" textAnchor="end">
      {isRunning ? "JUDGE DEMO RUN ACTIVE" : "DIGITAL TWIN ACTIVE"} · 2s TELEMETRY
    </text>

    <path d="M151 224H877" className="schematic-pipe-base" />
    <path d="M151 224H877" className={`schematic-pipe-flow ${safe ? "route-reuse" : "route-drain"}`} />
    <path d="M877 224H925V105H1013" className="schematic-pipe-base" />
    <path d="M877 224H925V105H1013" className={`schematic-pipe-flow schematic-branch ${safe ? "route-reuse" : "route-idle"}`} />
    <path d="M877 224H925V278H1015" className="schematic-pipe-base" />
    <path d="M877 224H925V278H1015" className={`schematic-pipe-flow schematic-branch ${safe ? "route-idle" : "route-drain"}`} />
    <g className={`schematic-flow-arrows ${safe ? "arrows-safe" : "arrows-danger"}`} aria-hidden="true">
      <path d="M190 218l10 6-10 6m146-12l10 6-10 6m148-12l10 6-10 6m146-12l10 6-10 6m138-12l10 6-10 6" />
    </g>

    <g className={`schematic-equipment collection-tank ${selectedStage === 0 ? "schematic-selected-stage" : ""}`}>
      <text className="schematic-stage" x="99" y="57" textAnchor="middle">01 · COLLECT</text>
      <rect x="82" y="75" width="34" height="11" rx="2" className="schematic-metal" />
      <rect x="77" y="85" width="44" height="6" rx="2" className="schematic-metal" />
      <g clipPath="url(#raw-tank-interior)">
        <rect x="49" y={220 - rawHeight} width="101" height={rawHeight + 4} fill="url(#raw-greywater)" className="schematic-liquid" />
        <path d={`M49 ${220 - rawHeight}q17-6 34 0t34 0t34 0`} className="schematic-wave wave-raw" />
        <circle cx="77" cy="197" r="2.7" className="schematic-bubble" />
        <circle cx="121" cy="205" r="2" className="schematic-bubble bubble-delay" />
      </g>
      <path d="M49 138h101v82q0 10-10 10H59q-10 0-10-10z" className="schematic-glass" />
      <path d="M60 147v53m78-53v53" className="schematic-glint" />
      <text className="schematic-label" x="99" y="257" textAnchor="middle">RAW GREYWATER</text>
      <text className="schematic-value" x="99" y="273" textAnchor="middle">{number(telemetry?.inlet_turbidity, 1)} NTU · pH {number(telemetry?.inlet_ph, 2)}</text>
      <text className="schematic-note" x="99" y="288" textAnchor="middle">SINK · SHOWER · LAUNDRY</text>
    </g>

    <g className={`schematic-equipment ${selectedStage === 1 ? "schematic-selected-stage" : ""}`}>
      <text className="schematic-stage" x="265" y="57" textAnchor="middle">02 · SCREEN</text>
      <rect x="220" y="133" width="90" height="91" rx="9" className="schematic-housing" />
      <path d="M222 184h86v30q0 8-8 8h-70q-8 0-8-8z" fill="#a88a53" fillOpacity=".42" />
      <path d="M231 147l66 36m-66-18l48 27m-48-45l66 36m-64 14l61-42m-61 23l64-44m-63 63l63-43" className="screen-mesh" />
      <path d="M229 143h72m-72 5h72" className="screen-rim" />
      <text className="schematic-label" x="265" y="257" textAnchor="middle">COARSE SCREEN</text>
      <text className="schematic-note" x="265" y="273" textAnchor="middle">MESH + SETTLING</text>
      <text className="schematic-note" x="265" y="288" textAnchor="middle">SOLIDS RETAINED</text>
    </g>

    <g className={`schematic-equipment ${selectedStage === 2 ? "schematic-selected-stage" : ""}`}>
      <text className="schematic-stage" x="431" y="57" textAnchor="middle">03 · FILTER</text>
      <path d="M401 128h60v14l12 13v63q0 10-10 10h-64q-10 0-10-10v-63l12-13z" className="schematic-glass schematic-vessel" />
      <path d="M399 171h75v18h-75z" className="media-gravel" />
      <path d="M399 189h75v21h-75z" className="media-sand" />
      <path d="M399 210h75v17h-75z" className="media-charcoal" />
      <path d="M399 169h75m-75 22h75m-75 22h75" className="media-seams" />
      <path d="M414 106h33m-25 0v22m17-22v22" className="schematic-piping" />
      <text className="schematic-label" x="436" y="257" textAnchor="middle">MEDIA FILTER</text>
      <text className="schematic-value" x="436" y="273" textAnchor="middle">{number(telemetry?.filter_health_pct, 0)}% MEDIA HEALTH</text>
      <text className="schematic-note" x="436" y="288" textAnchor="middle">GRAVEL · FINE SAND</text>
    </g>

    <g className={`schematic-equipment ${selectedStage === 3 ? "schematic-selected-stage" : ""}`}>
      <text className="schematic-stage" x="591" y="57" textAnchor="middle">04 · POLISH</text>
      <path d="M563 139h56v12l11 12v55q0 10-10 10h-58q-10 0-10-10v-55l11-12z" className="schematic-glass schematic-vessel" />
      <rect x="563" y="164" width="67" height="57" rx="3" className="carbon-bed" />
      <g className="carbon-grains">
        <circle cx="574" cy="174" r="3" /><circle cx="587" cy="171" r="2.5" /><circle cx="602" cy="176" r="3" /><circle cx="617" cy="171" r="2.5" />
        <circle cx="579" cy="187" r="2.5" /><circle cx="595" cy="187" r="3" /><circle cx="611" cy="190" r="2.5" /><circle cx="623" cy="184" r="2" />
        <circle cx="573" cy="202" r="2.5" /><circle cx="588" cy="204" r="3" /><circle cx="605" cy="201" r="2.5" /><circle cx="619" cy="207" r="3" />
      </g>
      <path d="M576 111h30m-23 0v28m16-28v28" className="schematic-piping" />
      <text className="schematic-label" x="596" y="257" textAnchor="middle">CARBON POLISH</text>
      <text className="schematic-note" x="596" y="273" textAnchor="middle">ACTIVATED CARBON</text>
      <text className="schematic-note" x="596" y="288" textAnchor="middle">ADSORPTION MEDIA</text>
    </g>

    <g className={`schematic-equipment ${selectedStage === 4 ? "schematic-selected-stage" : ""}`}>
      <text className="schematic-stage" x="761" y="57" textAnchor="middle">05 · VERIFY</text>
      <rect x="703" y="140" width="116" height="78" rx="8" className="sensor-housing" />
      <rect x="713" y="150" width="96" height="45" rx="4" className="sensor-screen" />
      <text className="sensor-caption" x="721" y="163">OUTLET QUALITY</text>
      <text className="sensor-number" x="721" y="179">pH {number(telemetry?.outlet_ph, 2)}</text>
      <text className="sensor-number" x="721" y="190">{number(telemetry?.outlet_turbidity, 1)} NTU</text>
      <circle cx="801" cy="205" r="4" className={`sensor-led ${safe ? "led-safe" : "led-danger"}`} />
      <text className="schematic-label" x="761" y="257" textAnchor="middle">DUAL SENSOR CHECK</text>
      <text className="schematic-note" x="761" y="273" textAnchor="middle">pH 6.5–8.5</text>
      <text className="schematic-note" x="761" y="288" textAnchor="middle">TURBIDITY ≤ 30 NTU</text>
    </g>

    <g className={`schematic-vials ${safe ? "vials-safe" : "vials-unsafe"}`} role="img" aria-label="Paired glass outlet sample vials">
      <text className="vial-caption" x="844" y="151" textAnchor="middle">SAMPLE</text>
      <path d="M824 159h7v7l4 5v34q0 4-4 4h-7q-4 0-4-4v-34l4-5z" className="vial-glass" />
      <path d="M845 159h7v7l4 5v34q0 4-4 4h-7q-4 0-4-4v-34l4-5z" className="vial-glass" />
      <rect x="821" y="188" width="14" height="17" rx="2" className="vial-liquid" />
      <rect x="842" y="188" width="14" height="17" rx="2" className="vial-liquid" />
      <path d="M823 157h9m12 0h9" className="vial-cap" />
    </g>

    <g className="schematic-equipment">
      <text className="schematic-stage" x="895" y="57" textAnchor="middle">06 · DIVERT</text>
      <rect x="864" y="107" width="62" height="27" rx="6" className="actuator-housing" />
      <text className="actuator-text" x="895" y="124" textAnchor="middle">AUTO</text>
      <path d="M895 134v68" className="valve-stem" />
      <circle cx="895" cy="224" r="21" className={`valve-body ${safe ? "valve-body-safe" : "valve-body-danger"}`} />
      <path d="M883 212l24 24m0-24l-24 24" className={`valve-disc ${safe ? "disc-reuse" : "disc-drain"}`} />
      <circle cx="895" cy="224" r="4" className="valve-center" />
      <text className={`route-indicator ${safe ? "route-green" : "route-red"}`} x="895" y="260" textAnchor="middle">{safe ? "REUSE OPEN" : "DRAIN OPEN"}</text>
      <text className="schematic-note" x="895" y="276" textAnchor="middle">SOLENOID DIVERTER</text>
    </g>

    <g className={`schematic-equipment reuse-destination ${safe ? "destination-selected" : ""} ${selectedStage === 5 ? "schematic-selected-stage" : ""}`}>
      <text className="destination-heading" x="1059" y="67" textAnchor="middle">REUSE TANK</text>
      <g clipPath="url(#reuse-tank-interior)">
        <rect x="1014" y={163 - reuseHeight} width="91" height={reuseHeight + 4} fill="url(#reuse-water)" className="schematic-liquid" />
        <path d={`M1014 ${163 - reuseHeight}q15-5 30 0t30 0t30 0`} className="schematic-wave wave-reuse" />
      </g>
      <path d="M1014 109h91v54q0 8-8 8h-75q-8 0-8-8z" className="schematic-glass" />
      <path d="M1024 118v37m71-37v37" className="schematic-glint" />
      <text className="destination-value" x="1059" y="193" textAnchor="middle">{number(telemetry?.reuse_tank_pct, 0)}% · {safe ? "FILLING" : "ISOLATED"}</text>
      <g className="reuse-use-icons">
        <path d="M1004 221q12-17 26-9-2 15-20 15m3 2 14-13" />
        <text x="1038" y="225">GARDEN</text>
        <path d="M1092 211h18v5h-18zm3 6v11q0 5 6 5t6-5v-11m-14-1 3 4m9-4-3 4" />
        <text x="1092" y="247">FLUSH</text>
      </g>
    </g>

    <g className={`schematic-equipment drain-destination ${!safe ? "destination-danger" : ""}`}>
      <text className="destination-heading" x="1059" y="264" textAnchor="middle">SAFETY DRAIN</text>
      <path d="M1032 280h54l-5 25h-44z" className="drain-housing" />
      <path d="M1036 286h46m-43 7h40m-37 7h34" className="drain-grille" />
      <text className={`destination-value ${!safe ? "drain-value" : ""}`} x="1059" y="324" textAnchor="middle">{safe ? "STANDBY" : "ACTIVE · DIVERTED"}</text>
    </g>

    <g className="schematic-particles" aria-hidden="true">
      {[0, 1, 2, 3].map((particle) => <circle className="moving-particle" key={particle} r={particle % 2 ? 3 : 4} cy="224" style={{ animationDelay: `${particle * -0.75}s` }}>
        <animate attributeName="cx" from="158" to="865" dur={flowDuration} repeatCount="indefinite" />
      </circle>)}
      <circle className={`branch-particle branch-reuse ${safe ? "particle-active" : ""}`} r="4">
        <animateMotion dur={isRunning ? "1.5s" : "3s"} repeatCount="indefinite" path="M878 224H925V105H1011" />
      </circle>
      <circle className={`branch-particle branch-drain ${!safe ? "particle-active" : ""}`} r="4">
        <animateMotion dur={isRunning ? "1.5s" : "3s"} repeatCount="indefinite" path="M878 224H925V278H1013" />
      </circle>
    </g>
    <g className="schematic-legend">
      <circle cx="31" cy="346" r="4" className="legend-live-dot" />
      <text x="42" y="349">SIMULATED SENSOR DATA</text>
      <path d="M257 346h28" className="legend-safe-line" />
      <text x="293" y="349">SAFE · REUSE ROUTE</text>
      <path d="M474 346h28" className="legend-danger-line" />
      <text x="510" y="349">UNSAFE · DIVERT TO DRAIN</text>
      <text x="1177" y="349" textAnchor="end">LIMITS: pH 6.5–8.5 · TURBIDITY ≤30 NTU</text>
    </g>
  </svg>;
}

function SliderControl({ label, value, min, max, step, unit, onChange }) {
  const display = Number.isInteger(step) ? number(value) : Number(value).toFixed(1);
  return <label className="slider-control">
    <span className="slider-label">{label}<b>{display} <small>{unit}</small></b></span>
    <input type="range" min={min} max={max} step={step} value={value} onChange={(event) => onChange(event.target.value)} />
    <span className="slider-range"><span>{min}</span><span>{max}</span></span>
  </label>;
}

function TankGauge({ title, value, tone, sub }) {
  return <div className="tank-gauge">
    <div className="tank-topline"><span>{title}</span><strong>{number(value, 0)}<small>%</small></strong></div>
    <div className={`tank-track tank-${tone}`}><i style={{ width: `${value}%` }}><span /></i></div>
    <div className="tank-caption"><span>{sub}</span><span>{value >= 85 ? "HIGH" : value <= 20 ? "LOW" : "NORMAL"}</span></div>
  </div>;
}

function BenchmarkMetric({ label, input, output, unit, reduction }) {
  return <div className="benchmark-metric"><span>{label} REDUCTION</span><strong>{reduction}</strong><small>{input} → {output} {unit}</small></div>;
}

function ChartTooltip({ active, payload, label }) {
  if (!active || !payload?.length) return null;
  return <div className="chart-tooltip"><strong>{new Date(label).toLocaleTimeString()}</strong>{payload.map((point) => <span key={point.dataKey} style={{ color: point.color }}>{point.name}: {number(point.value, 1)} NTU</span>)}</div>;
}

function ForecastTooltip({ active, payload, label }) {
  if (!active || !payload?.length) return null;
  return <div className="chart-tooltip"><strong>{label}</strong>{payload.map((point) => <span key={point.dataKey} style={{ color: point.color }}>{point.name}: {number(point.value)} L/day</span>)}</div>;
}

export default App;

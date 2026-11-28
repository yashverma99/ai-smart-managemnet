import asyncio
import math
import os
import random
import threading
from contextlib import asynccontextmanager
from datetime import datetime, timezone
from typing import Dict, List

from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel, Field


class SimulationConfig(BaseModel):
    residents: int = Field(default=100, ge=1, le=500)
    inlet_turbidity: float = Field(default=133.0, ge=0.0, le=1000.0)
    inlet_ph: float = Field(default=7.2, ge=0.0, le=14.0)
    filter_days_used: int = Field(default=10, ge=0, le=3650)


STATE_LOCK = threading.Lock()
CONFIG = SimulationConfig()
LATEST: Dict = {}
HISTORY: List[Dict] = []
ALERTS: List[Dict] = []
BASELINE_TURBIDITY_REMOVAL = 0.7894
PILOT_BENCHMARK = {
    "tss": {"inlet_mg_L": 216.0, "outlet_mg_L": 12.0, "reduction_pct": 94.44},
    "cod": {"inlet_mg_L": 831.6, "outlet_mg_L": 116.5, "reduction_pct": 85.98},
    "turbidity": {"inlet_ntu": 133.0, "outlet_ntu": 28.0, "reduction_pct": 78.94},
    "source": "Nagpur Study reference pilot benchmark; not live prototype data",
}


def _filter_health(days_used: int) -> float:
    return round(max(0.0, min(100.0, 100.0 - max(0, days_used - 45) * 1.8)), 1)


def _turbidity_efficiency(days_used: int) -> float:
    clogging = max(0, days_used - 45) * 0.012
    return BASELINE_TURBIDITY_REMOVAL * max(0.35, 1.0 - clogging)


def _forecast(residents: int) -> List[Dict]:
    """Fit y = intercept + slope*x to 14 deterministic synthetic usage days."""
    historical = [
        residents * 36.0 * (1.0 + 0.07 * math.sin(day * 0.72) + 0.025 * math.cos(day * 0.31))
        for day in range(14)
    ]
    x_mean = 6.5
    y_mean = sum(historical) / len(historical)
    denominator = sum((day - x_mean) ** 2 for day in range(14))
    slope = sum((day - x_mean) * (value - y_mean) for day, value in enumerate(historical)) / denominator
    intercept = y_mean - slope * x_mean

    forecast = []
    for day in range(14, 21):
        generated = max(0.0, intercept + slope * day)
        forecast.append(
            {
                "day": f"Day {day - 13}",
                "generated_L": round(generated, 1),
                "recoverable_reuse_L": round(generated * 0.60, 1),
                "non_potable_demand_L": round(residents * 20.0, 1),
            }
        )
    return forecast


def _build_telemetry() -> Dict:
    config = CONFIG
    inlet_turbidity = max(0.0, config.inlet_turbidity + random.uniform(-2.2, 2.2))
    inlet_ph = max(0.0, min(14.0, config.inlet_ph + random.uniform(-0.035, 0.035)))
    efficiency = _turbidity_efficiency(config.filter_days_used)
    outlet_turbidity = max(0.0, inlet_turbidity * (1.0 - efficiency) + random.uniform(-0.7, 0.7))
    outlet_ph = max(0.0, min(14.0, inlet_ph + random.uniform(-0.025, 0.025)))
    is_safe = outlet_turbidity <= 30.0 and 6.5 <= outlet_ph <= 8.5
    valve_status = "OPEN_TO_REUSE_TANK" if is_safe else "DIVERT_TO_DRAIN"
    daily_generated = config.residents * 36.0
    daily_recoverable = daily_generated * 0.60
    health = _filter_health(config.filter_days_used)

    alerts = []
    if not is_safe:
        reasons = []
        if outlet_turbidity > 30.0:
            reasons.append(f"turbidity {outlet_turbidity:.1f} NTU exceeds 30 NTU")
        if not 6.5 <= outlet_ph <= 8.5:
            reasons.append(f"pH {outlet_ph:.2f} is outside 6.5–8.5")
        alerts.append(
            {
                "severity": "critical",
                "message": "Unsafe water diverted to drain — " + "; ".join(reasons) + ".",
            }
        )
    if config.filter_days_used > 60 or health < 50.0:
        alerts.append(
            {
                "severity": "warning",
                "message": f"Filter maintenance recommended — media age {config.filter_days_used} days, health {health:.1f}%.",
            }
        )

    return {
        "timestamp": datetime.now(timezone.utc).isoformat(),
        "config": config.model_dump(),
        "inlet_turbidity": round(inlet_turbidity, 2),
        "outlet_turbidity": round(outlet_turbidity, 2),
        "inlet_ph": round(inlet_ph, 2),
        "outlet_ph": round(outlet_ph, 2),
        "turbidity_reduction_pct": round(max(0.0, (1.0 - outlet_turbidity / max(inlet_turbidity, 0.01)) * 100.0), 2),
        "is_safe": is_safe,
        "valve_status": valve_status,
        "filter_health_pct": health,
        "daily_generated_L": round(daily_generated, 1),
        "daily_recoverable_L": round(daily_recoverable, 1),
        "monthly_displaced_L": round(daily_recoverable * 30.0, 1),
        "non_potable_demand_L": round(config.residents * 20.0, 1),
        "raw_tank_pct": round(min(100.0, max(0.0, 42.0 + 10.0 * math.sin(datetime.now().timestamp() / 90.0))), 1),
        "reuse_tank_pct": round(
            min(100.0, max(0.0, (68.0 if is_safe else 43.0) + 8.0 * math.sin(datetime.now().timestamp() / 115.0))),
            1,
        ),
        "alerts": alerts,
        "forecast": _forecast(config.residents),
        "pilot_benchmark": PILOT_BENCHMARK,
    }


def _update_telemetry() -> None:
    global LATEST, HISTORY, ALERTS
    snapshot = _build_telemetry()
    with STATE_LOCK:
        LATEST = snapshot
        HISTORY.append(
            {
                "timestamp": snapshot["timestamp"],
                "inlet_turbidity": snapshot["inlet_turbidity"],
                "outlet_turbidity": snapshot["outlet_turbidity"],
            }
        )
        HISTORY = HISTORY[-30:]
        ALERTS = list(snapshot["alerts"])


async def _simulator_loop() -> None:
    while True:
        _update_telemetry()
        await asyncio.sleep(2)


@asynccontextmanager
async def lifespan(_: FastAPI):
    _update_telemetry()
    task = asyncio.create_task(_simulator_loop())
    try:
        yield
    finally:
        task.cancel()
        try:
            await task
        except asyncio.CancelledError:
            pass


app = FastAPI(title="RE-GREEN WATER Digital Twin API", version="1.0.0", lifespan=lifespan)
allowed_origins = [
    origin.strip()
    for origin in os.getenv("CORS_ORIGINS", "http://localhost:5173,http://127.0.0.1:5173").split(",")
    if origin.strip()
]
app.add_middleware(
    CORSMiddleware,
    allow_origins=allowed_origins,
    allow_credentials=True,
    allow_methods=["GET", "POST"],
    allow_headers=["Content-Type"],
)


@app.post("/api/configure")
async def configure(config: SimulationConfig) -> Dict:
    global CONFIG
    with STATE_LOCK:
        CONFIG = config
    _update_telemetry()
    with STATE_LOCK:
        return {"status": "configured", "config": CONFIG.model_dump(), "telemetry": LATEST}


@app.get("/api/telemetry")
async def telemetry() -> Dict:
    with STATE_LOCK:
        return {**LATEST, "history": list(HISTORY), "alert_feed": list(ALERTS)}


@app.get("/api/health")
async def health() -> Dict:
    return {"status": "ok"}

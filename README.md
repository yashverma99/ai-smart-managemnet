# RE-GREEN WATER — Digital Twin

A greywater-reuse dashboard with a React/Vite frontend and a FastAPI simulation backend. The dashboard displays synthetic telemetry, treatment stages, water-quality checks, reuse/diversion decisions, and a guided experiment.

> This is a simulation, not a physical sensor network or a water-safety certification system.

## Run locally

Start the API in one terminal:

```powershell
cd backend
py -m venv .venv
.\.venv\Scripts\Activate.ps1
pip install -r requirements.txt
uvicorn main:app --reload --port 8000
```

Start the frontend in a second terminal:

```powershell
cd frontend
npm ci
npm run dev
```

The Vite development server proxies `/api` requests to `http://localhost:8000`. Open the URL printed by Vite (normally `http://localhost:5173`).

## Deploy the full stack to Vercel

The root [`vercel.json`](./vercel.json) defines two Vercel Services:

- `frontend/` is built as a Vite app and serves the dashboard.
- `backend/` runs the FastAPI app from `main:app`.
- Requests to `/api/*` go to FastAPI; all other paths go to the frontend.

To deploy:

1. Import this GitHub repository into Vercel.
2. Set the project root directory to the repository root (`./`), not `frontend/` or `backend/`.
3. Use the **Services** framework preset. Vercel reads the service roots and routes from `vercel.json`.
4. Deploy. No environment variables are required for the default same-domain API setup.

The API is available at `/api/telemetry`, `/api/configure`, and `/api/health`. For local development only, Vite forwards those paths to the local FastAPI server.

## Notes

- Telemetry and treatment results are synthetic and held in backend process memory; they are not persistent records.
- The displayed treatment limits are operational demo thresholds. Non-potable reuse still requires appropriate validation, disinfection, and lab testing.

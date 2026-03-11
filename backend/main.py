import os
import duckdb
from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel

app = FastAPI()

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_methods=["*"],
    allow_headers=["*"],
)


db_path = ":memory:"
conn = duckdb.connect(db_path)

# Initialize table mapping the parquet files
# Note: we are loading all files to one conceptual table for easy querying
def init_db():
    base_dir = os.path.abspath(os.path.join(os.path.dirname(__file__), "../data/player_data"))
    
    # We create a view covering all parquet files in all day folders.
    # duckdb can natively read parquet files using wildcards
    query = f"""
    CREATE OR REPLACE VIEW events AS 
    SELECT 
        user_id,
        match_id,
        map_id,
        x,
        y,
        z,
        ts,
        CAST(event AS VARCHAR) as event_type
    FROM read_parquet('{base_dir}/**/*.nakama-0', union_by_name=true);
    """
    conn.execute(query)
    print("Database initialized with parquet view.")

init_db()


@app.get("/api/maps")
def get_maps():
    result = conn.execute("SELECT DISTINCT map_id FROM events").fetchall()
    return {"maps": [r[0] for r in result if r[0] is not None]}

@app.get("/api/matches")
def get_matches(map_id: str = None):
    query = "SELECT DISTINCT match_id FROM events"
    if map_id:
        query += f" WHERE map_id = '{map_id}'"
    query += " LIMIT 100" # Limit for performance while selecting
    
    result = conn.execute(query).fetchall()
    return {"matches": [r[0] for r in result]}

@app.get("/api/match/{match_id}")
def get_match_data(match_id: str):
    query = f"""
    SELECT 
        user_id,
        map_id,
        x,
        z,
        ts,
        event_type
    FROM events
    WHERE match_id = '{match_id}'
    ORDER BY ts ASC
    """
    
    # Execute query and fetch as dictionaries
    df = conn.execute(query).df()
    
    # Clean up any potential NaNs
    df = df.fillna("")
    
    data = df.to_dict(orient="records")
    return {"data": data}

from fastapi.staticfiles import StaticFiles

# Mount the static directory to serve our frontend
# The frontend folder will be located in the same directory as the backend for simplicity
frontend_dir = os.path.abspath(os.path.join(os.path.dirname(__file__), "../frontend/public"))
app.mount("/", StaticFiles(directory=frontend_dir, html=True), name="static")

if __name__ == "__main__":
    import uvicorn
    uvicorn.run(app, host="0.0.0.0", port=8000)

import json
import os
import sys
import time
from datetime import datetime, timedelta

import pyarrow.dataset as ds


def normalize_symbol(value):
    return str(value).upper().replace(".SH", "").replace(".SZ", "").replace(".BJ", "").removeprefix("SH").removeprefix("SZ").removeprefix("BJ")


def main():
    symbol = normalize_symbol(sys.argv[1])
    days = int(sys.argv[2])
    root = sys.argv[3]
    data_root = os.path.join(root, "4_bond_etf", "etf_kline") if symbol.startswith(("5", "15")) else os.path.join(root, "1_kline_data", "daily_forward")
    cutoff = (datetime.now() - timedelta(days=days)).strftime("%Y%m%d")
    dataset = ds.dataset(data_root, format="parquet", partitioning="hive")
    symbol_values = [symbol, f"{symbol}.SH", f"{symbol}.SZ", f"{symbol}.BJ", f"SH.{symbol}", f"SZ.{symbol}", f"BJ.{symbol}", f"SH{symbol}", f"SZ{symbol}", f"BJ{symbol}"]
    table = dataset.to_table(
        columns=["symbol", "time", "open", "high", "low", "close", "volume", "amount"],
        filter=((ds.field("dt") >= int(cutoff)) & ds.field("symbol").isin(symbol_values)),
    )
    rows = []
    for row in table.to_pylist():
        if normalize_symbol(row["symbol"]) != symbol:
            continue
        value = row["time"]
        if hasattr(value, "timestamp"):
            timestamp = int(value.timestamp())
        else:
            timestamp = int(value)
        rows.append({
            "time": timestamp,
            "open": float(row["open"]),
            "high": float(row["high"]),
            "low": float(row["low"]),
            "close": float(row["close"]),
            "volume": float(row["volume"] or 0),
            "amount": float(row["amount"] or 0),
        })
    rows.sort(key=lambda item: item["time"])
    print(json.dumps(rows, ensure_ascii=True, separators=(",", ":")))


if __name__ == "__main__":
    main()

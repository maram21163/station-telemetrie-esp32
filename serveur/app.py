from flask import Flask, request, jsonify
from flask_cors import CORS
from datetime import datetime

app = Flask(__name__)
CORS(app)

# ================= STOCKAGE DONNÉES =================
last_data = {
    "temperature": 0,
    "humidity": 0,
    "pressure": 0,
    "lux": 0,
    "mq135": 0,
    "status": "Aucune donnée",
    "time": ""
}

# ================= TEST =================
@app.route('/test', methods=['GET'])
def test():
    return "ESP32 Server OK"

# ================= RECEVOIR DONNÉES ESP32 =================
@app.route('/data', methods=['POST'])
def receive_data():

    print("\n🔥 POST /data reçu")
    print("Form data:", request.form)

    global last_data

    try:
        temp = float(request.form.get("temp", 0))
        hum = float(request.form.get("hum", 0))
        pressure = float(request.form.get("pressure", 0))
        lux = float(request.form.get("lux", 0))
        mq135 = float(request.form.get("mq135", 0))

        last_data.update({
            "temperature": temp,
            "humidity": hum,
            "pressure": pressure,
            "lux": lux,
            "mq135": mq135,
            "time": datetime.now().strftime("%Y-%m-%d %H:%M:%S")
        })

        # ================= ANALYSE SIMPLE =================
        if temp == 0 and hum == 0:
            last_data["status"] = "❌ Capteurs non détectés"
        elif mq135 > 400:
            last_data["status"] = "⚠ Air pollué"
        else:
            last_data["status"] = "✅ Système OK"

        print("===== DONNÉES REÇUES =====")
        print(last_data)

        return "OK", 200

    except Exception as e:
        print("❌ ERREUR:", e)
        return "ERROR", 400

# ================= DONNÉES POUR DASHBOARD =================
@app.route('/latest', methods=['GET'])
def latest():
    return jsonify(last_data)

# ================= START SERVER =================
if __name__ == "__main__":
    app.run(host="0.0.0.0", port=5000, debug=True)
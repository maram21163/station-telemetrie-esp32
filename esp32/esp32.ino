#include <WiFi.h>
#include <SPI.h>
#include <Adafruit_BMP280.h>
#include <Adafruit_Sensor.h>
#include <DHT.h>
#include <DHT_U.h>
#include <Wire.h>
#include <BH1750.h>
#include <HTTPClient.h>

const char* ssid = "NOM_DU_WIFI";
const char* password = "MOT_DE_PASSE";





#define BMP_CS   5
#define BMP_SCK  22
#define BMP_MOSI 21
#define BMP_MISO 18
#define DHTPIN 4
#define DHTTYPE DHT22
#define MQ135_PIN 34 
DHT dht(DHTPIN, DHTTYPE);

Adafruit_BMP280 bmp(BMP_CS, BMP_MOSI, BMP_MISO, BMP_SCK);

BH1750 lightMeter;
void setup() {
  Serial.begin(115200);
  
  
  // Connexion WiFi
  WiFi.begin(ssid, password);
  Serial.print("Connexion au WiFi");

  while (WiFi.status() != WL_CONNECTED) {
    delay(500);
    Serial.print(".");
  }

  Serial.println();
  Serial.println("WiFi connecté !");
  Serial.print("Adresse IP : ");
  Serial.println(WiFi.localIP());

   // capteur pression 
  if (!bmp.begin()) {
    Serial.println("BMP280 non détecté !");
    while (1);
  }
    Serial.begin(115200);
  Serial.println(F("DHT22 - Température & Humidité"));
  dht.begin();
Serial.begin(115200);
  // Initialisation I2C sur GPIO 19 (SDA) et GPIO 15 (SCL) 
  Wire.begin(19, 15);
  lightMeter.begin();
  Serial.println("BH1750 Test avec GPIO SDA=19, SCL=15");
 Serial.begin(115200);

}

void loop() {

  float pressure = bmp.readPressure();
  float humidity = dht.readHumidity();
  float temperature = dht.readTemperature();
  float lux = lightMeter.readLightLevel();
  float mq135 = analogRead(MQ135_PIN);

  if (isnan(humidity) || isnan(temperature)) {
    Serial.println("Erreur DHT22 !");
    delay(2000);
    return;
  }

  Serial.println("===== DATA =====");
  Serial.print("Temp: "); Serial.println(temperature);
  Serial.print("Hum: "); Serial.println(humidity);
  Serial.print("Pressure: "); Serial.println(pressure);
  Serial.print("Lux: "); Serial.println(lux);
  Serial.print("MQ135: "); Serial.println(mq135);

  // ================= ENVOI HTTP =================
  if (WiFi.status() == WL_CONNECTED) {

    HTTPClient http;

    String server = "http://ADRESSE_DU_PC:5000/data";

    String postData =
      "temp=" + String(temperature) +
      "&hum=" + String(humidity) +
      "&pressure=" + String(pressure) +
      "&lux=" + String(lux) +
      "&mq135=" + String(mq135);

    http.begin(server);
    http.addHeader("Content-Type", "application/x-www-form-urlencoded");

    int httpResponseCode = http.POST(postData);

    Serial.print("HTTP Response: ");
    Serial.println(httpResponseCode);

    http.end();
  }

  delay(3000);
}









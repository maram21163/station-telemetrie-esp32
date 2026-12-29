# Station de télémétrie

Des capteurs, un ESP32 et un tableau de bord web en temps réel.

![Tableau de bord avec des données simulées](images/telemetrie.jpg)

## Fonctionnement

1. L’ESP32 lit la température, l’humidité, la pression, la lumière et la qualité de l’air toutes les 3 secondes.
2. Il les envoie en Wi-Fi à un serveur Python (Flask), qui garde la dernière mesure.
3. Le tableau de bord lit le serveur et affiche jauges, historique et alertes. Il permet aussi l’export CSV.

Si le serveur ne répond pas, le tableau de bord passe en données simulées et l’indique à l’écran.

![Architecture](images/telemetrie-architecture.jpg)

## Matériel

| Capteur | Mesure | Broches de l’ESP32 |
|---|---|---|
| DHT22 | Température, humidité | 4 |
| BMP280 | Pression (SPI) | CS 5, SCK 22, MOSI 21, MISO 18 |
| BH1750 | Lumière (I²C) | SDA 19, SCL 15 |
| MQ135 | Qualité de l’air, valeur brute | 34 |

## Lancer le projet

1. `pip install flask flask-cors`, puis `python serveur/app.py`
2. Avant de téléverser, remplacez dans le programme `NOM_DU_WIFI` et `MOT_DE_PASSE` par ceux de votre réseau. Remplacez aussi `ADRESSE_DU_PC` par l’adresse de l’ordinateur qui fait tourner le serveur.
3. Téléverser `esp32/esp32.ino`.
4. Ouvrir `tableau_de_bord/index.html` sur le même ordinateur.

## Portfolio

Maquette 3D et autres projets : [portfolio de Maram Sallami](https://maram21163.github.io/maram-sallami-portfolio/#telemetrie)

// --- Pines Cajón 1 ---
const int sensor1 = 2;
const int verde1  = 4;
const int rojo1   = 5;

// --- Pines Cajón 2 ---
const int sensor2 = 3;
const int verde2  = 6;
const int rojo2   = 7;

// --- Pines Cajón 3 ---
const int sensor3 = 8;
const int verde3  = 9;
const int rojo3   = 10;

// --- Pines Cajón 4 ---
const int sensor4 = 11;
const int verde4  = 12;
const int rojo4   = 13;

// --- Estabilizador de lectura para evitar parpadeos ---
unsigned long ultimaDeteccion[4] = {0, 0, 0, 0};
const unsigned long tiempoRetencion = 1000; // Mantiene rojo 1 seg extra si se mueve tantito

// Arreglos para controlar los 4 cajones de forma ordenada
const int sensores[4] = {sensor1, sensor2, sensor3, sensor4};
const int verdes[4]   = {verde1, verde2, verde3, verde4};
const int rojos[4]    = {rojo1, rojo2, rojo3, rojo4};

void setup() {
  for (int i = 0; i < 4; i++) {
    pinMode(sensores[i], INPUT);
    pinMode(verdes[i], OUTPUT);
    pinMode(rojos[i], OUTPUT);
  }
  Serial.begin(9600);
}

void loop() {
  for (int i = 0; i < 4; i++) {
    int lectura = digitalRead(sensores[i]);

    if (lectura == LOW) {
      ultimaDeteccion[i] = millis();
    }

    // Si detecta carro (o está dentro del tiempo de estabilización) -> ROJO
    if (millis() - ultimaDeteccion[i] < tiempoRetencion && ultimaDeteccion[i] != 0) {
      digitalWrite(rojos[i], HIGH);
      digitalWrite(verdes[i], LOW);
    } else {
      // Si está libre -> VERDE
      digitalWrite(rojos[i], LOW);
      digitalWrite(verdes[i], HIGH);
    }
  }

  // Monitoreo de los 4 cajones en el Monitor Serial
  for (int i = 0; i < 4; i++) {
    Serial.print("C");
    Serial.print(i + 1);
    Serial.print(": ");
    Serial.print(digitalRead(rojos[i]) == HIGH ? "OCUPADO" : "LIBRE");
    if (i < 3) Serial.print(" | ");
  }
  Serial.println();

  delay(50);
}

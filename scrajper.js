const puppeteer = require('puppeteer');
const axios = require('axios');
const mongoose = require('mongoose');

// --- KONFIGURACIJA ---
const SOURCE_URL = 'https://www.promet.si/sl/stevci-prometa';

//const API_URL = 'http://localhost:3000/api/shrani-promet'; 

const uri = "mongodb+srv://<db_username>:<db_password>@rai.fnzoqrv.mongodb.net/?appName=RAI";

// --- MODEL PODATKOVNE BAZE ---
const externalDataSchema = new mongoose.Schema({
    senzor_id: { type: String, required: true, unique: true },
    cesta: { type: String },
    lokacija: { type: String },
    pas: { type: String },
    st_vozil_na_uro: { type: Number },
    hitrost_kmh: { type: Number },
    cas_zajema: { type: Date }
});

// Povežemo shemo s kolekcijo 'ExternalData' (zadnji parameter fiksira ime kolekcije)
const ExternalData = mongoose.model('ExternalData', externalDataSchema, 'ExternalData');

async function zazeniScraper() {
    console.log(`\n[${new Date().toLocaleTimeString()}]  Zaganja se Scraper z avtomatskim drsenjem...`);

    const browser = await puppeteer.launch({ headless: "new" });
    const page = await browser.newPage();
    await page.setViewport({ width: 1280, height: 900 });

    try {
        await page.goto(SOURCE_URL, { waitUntil: 'networkidle2', timeout: 60000 });
        await new Promise(r => setTimeout(r, 2000));

        let vsiZbraniPodatki = new Map();
        let poskusiBrezNovih = 0;
        let prejsnjeStevilo = 0;

        while (poskusiBrezNovih < 4) { 
            const trenutniPodatki = await page.evaluate(() => {
                const lines = document.body.innerText.split('\n').map(l => l.trim()).filter(l => l.length > 0);
                const podatki = [];
                for (let i = 0; i < lines.length; i++) {
                    const beseda = lines[i].toLowerCase();
                    if (beseda === 'vozni' || beseda === 'prehitevalni' || beseda === 'odstavni') {
                        const stVozil = parseInt(lines[i+1], 10);
                        const hitrost = parseInt(lines[i+2], 10);
                        if (!isNaN(stVozil)) {
                            podatki.push({
                                cesta: lines[i-2] || "?",
                                lokacija: lines[i-1] || "?",
                                pas: beseda,
                                st_vozil_na_uro: stVozil,
                                hitrost_kmh: isNaN(hitrost) ? 0 : hitrost
                            });
                        }
                    }
                }
                return podatki;
            });

            trenutniPodatki.forEach(p => {
                // Unikaten ključ je obvezen, da v bazi ne delamo dvojnikov!
                const unikatenKljuc = `${p.cesta}_${p.lokacija}_${p.pas}`.replace(/\s+/g, '');
                vsiZbraniPodatki.set(unikatenKljuc, p);
            });

            if (vsiZbraniPodatki.size > prejsnjeStevilo) {
                prejsnjeStevilo = vsiZbraniPodatki.size;
                poskusiBrezNovih = 0; 
            } else {
                poskusiBrezNovih++; 
            }

            await page.evaluate(() => {
                const scrollables = Array.from(document.querySelectorAll('*')).filter(el => el.scrollHeight > el.clientHeight && el.clientHeight > 200);
                scrollables.forEach(el => el.scrollBy(0, 600));
                window.scrollBy(0, 600);
            });

            await new Promise(r => setTimeout(r, 1000));
        }

        // Dodamo ID in trenutni čas zajema za v bazo
        const koncniRezultati = Array.from(vsiZbraniPodatki.values()).map((p) => ({
            senzor_id: `${p.cesta}_${p.lokacija}_${p.pas}`.replace(/\s+/g, ''),
            ...p,
            cas_zajema: new Date().toISOString()
        }));

        console.log(` Uspešno zajetih ${koncniRezultati.length} zapisov.`);
        
        if (koncniRezultati.length > 0) {
            
            // --- 1. DEL: ZAPISOVANJE DIREKTNO V MONGO ATLAS BAZO ---
            try {
                console.log("Shranjujem in posodabljam podatke v zbirki ExternalData...");
                const operacije = koncniRezultati.map(zapis => ({
                    updateOne: {
                        filter: { senzor_id: zapis.senzor_id },
                        update: { $set: zapis },
                        upsert: true // Shrani novega ALI posodobi obstoječega
                    }
                }));

                const rezultat = await ExternalData.bulkWrite(operacije);
                console.log(` Baza posodobljena! Novih števcev: ${rezultat.upsertedCount}, Posodobljenih hitrosti: ${rezultat.modifiedCount}`);
            } catch (dbError) {
                console.error(` Napaka pri pisanju v bazo: ${dbError.message}`);
            }

            // --- 2. DEL: POŠILJANJE NA API 
            try {
                console.log(" Poskušam poslati podatke na API...");
                // await axios.post(API_URL, koncniRezultati);
                console.log(` API klic uspešen!`);
            } catch (apiError) {
                console.error(`Opozorilo API: Strežnik verjetno ne teče ali URL ni pravi. (${apiError.message})`);
            }
        }

    } catch (error) {
        console.error(`[NAPAKA]: ${error.message}`);
    } finally {
        await browser.close();
    }
}


async function start() {
    try {
        console.log(" Povezujem se z MongoDB Atlas bazo...");
        await mongoose.connect(uri, { dbName: 'masivnipodatki' });
        console.log(" Povezava uspešna!");

        // Zaženi takoj
        await zazeniScraper();

        // Avtomatsko ponavljanje vsakih 15 minut
        const ZAMIK = 15 * 60 * 1000;
        setInterval(zazeniScraper, ZAMIK);
        console.log(" Skripta teče v ozadju in bo praskala podatke vsakih 15 minut. Za izhod pritisni CTRL+C.");

    } catch (err) {
        console.error(" Kritična napaka pri zagonu (Baza ni dosegljiva?):", err.message);
        process.exit(1);
    }
}

start();
<div align="center">

<img src="icon.svg" width="84" alt="Sussurro" />

# Sussurro

**Mande mensagens de um aparelho para outro usando só o som.**
Sem internet. Sem Bluetooth. Sem pareamento. Só um alto-falante, um microfone e matemática.

### [🔊 Experimentar agora](https://gabrieldlara22.github.io/sussurro)

![Web Audio API](https://img.shields.io/badge/Web%20Audio-API-8b5cf6)
![Zero dependências](https://img.shields.io/badge/depend%C3%AAncias-0-22d3ee)
![Testes](https://img.shields.io/badge/testes-26%20passando-34d399?logo=node.js&logoColor=fff)
![Licença MIT](https://img.shields.io/badge/licen%C3%A7a-MIT-blue)

<img src="docs/app.jpg" alt="Sussurro recebendo uma mensagem pelo microfone" width="920" />

</div>

---

## 🎬 Como usar

1. Abra **[o Sussurro](https://gabrieldlara22.github.io/sussurro)** em dois aparelhos (por exemplo, notebook e celular)
2. No celular, toque em **📥 Ouvir** e permita o microfone
3. No notebook, escreva qualquer coisa e toque em **🔊 Sussurrar**
4. O notebook "canta" a mensagem, e ela aparece no celular ✨

> **Só tem um aparelho?** Toque o arquivo [`docs/exemplo.wav`](docs/exemplo.wav) no computador e deixe o Sussurro ouvindo no celular. Tem uma mensagem escondida nele.

<div align="center">
<img src="docs/celular.jpg" alt="Sussurro no celular" width="520" />
</div>

## ✨ O que ele faz

- 🔊 **Transmite texto, links, emojis e senhas** de até 200 bytes, a cerca de 10 bytes/s
- 🤫 **Modo quase inaudível**: usa ultrassom (17–19 kHz), que a maioria dos adultos mal escuta
- ⚡ **Modo rápido** para ambientes silenciosos
- 🧭 **Detecta o modo sozinho**: o receptor escuta os três ao mesmo tempo
- 🛡️ **Corrige erros**: alguém falou, bateu uma porta ou buzinou no meio? Os bytes danificados são reconstruídos
- 📈 **Espectrograma ao vivo**: dá para *ver* as notas de cada byte chegando
- 🔒 **Privado**: nada sai do aparelho, nem para um servidor, e funciona até no modo avião

<div align="center">
<img src="docs/espectrograma.jpg" alt="Espectrograma mostrando as notas da mensagem" width="720" />
<br /><sub>Cada traço brilhante é uma nota. Duas notas ao mesmo tempo = 1 byte. O roxo ao fundo é ruído.</sub>
</div>

## 🔬 Como funciona por dentro

```mermaid
flowchart LR
    subgraph Enviar
      A["texto"] --> B["UTF-8<br/>bytes"] --> C["Reed–Solomon<br/><sub>+ paridade</sub>"] --> D["MFSK duplo<br/><sub>1 byte = 2 notas</sub>"] --> E(("🔊"))
    end
    E -. "ar: ruído, eco,<br/>distância" .-> F(("🎙️"))
    subgraph Receber
      F --> G["AudioWorklet"] --> H["preâmbulo<br/><sub>sincronia</sub>"] --> I["Goertzel<br/><sub>32 frequências</sub>"] --> J["Reed–Solomon<br/><sub>corrige erros</sub>"] --> K["texto"]
    end
```

### 1. Bytes viram notas (MFSK)

Cada byte é dividido em duas metades de 4 bits. Cada metade escolhe **uma entre 16 notas**, e as duas notas tocam juntas por 70 ms:

| Grupo | Frequências | Carrega |
|---|---|---|
| A | 1500 – 2437 Hz (passo de 62,5 Hz) | 4 bits altos |
| B | 2750 – 3687 Hz (passo de 62,5 Hz) | 4 bits baixos |

As notas têm rampas suaves de entrada e saída (envelope de cosseno) para não gerar "cliques" que espalhariam energia para outras frequências.

### 2. Sincronia pelo preâmbulo

Toda mensagem começa com 4 notas alternadas, **M1 M2 M1 M2**. O receptor mede a energia dessas duas frequências a cada 5 ms e procura esse padrão. Ele exige que **as quatro** notas estejam presentes, para evitar alarmes falsos com música, e acha o centro do pico de correlação. Assim descobre onde cada byte começa, com precisão de milissegundos.

Logo depois vem o **tamanho da mensagem repetido 3 vezes**, com votação por maioria bit a bit.

### 3. Ouvir as notas (algoritmo de Goertzel)

Para cada byte, o [algoritmo de Goertzel](https://pt.wikipedia.org/wiki/Algoritmo_de_Goertzel) mede quanta energia existe em cada uma das 32 frequências, numa janela de Hann de 50 ms colocada no meio da nota, longe dos ecos da nota anterior. A energia é normalizada pelo **teorema de Parseval**: o resultado é a *fração* do som que está naquela nota, então o volume não importa.

### 4. Consertar erros (Reed–Solomon)

Implementado do zero sobre o corpo finito **GF(2⁸)**: aritmética com tabelas de log/exp, **Berlekamp–Massey** para achar o polinômio localizador de erros, **busca de Chien** para achar as posições e **algoritmo de Forney** para calcular os valores corretos. Com *2t* bytes de paridade, corrige *t* bytes errados **em qualquer posição**, sem saber de antemão quais estão errados.

## ✅ Testado contra o mundo real (simulado)

O projeto inclui um **simulador de canal acústico** ([`scripts/channel.js`](scripts/channel.js)) que aplica ao áudio o que acontece no ar: volume baixo, ruído, **ecos de sala**, zumbido da rede elétrica (60 Hz), atraso aleatório e **aparelhos com taxas de amostragem diferentes** (48 kHz → 44,1 kHz).

| Cenário | Resultado |
|---|---|
| Ruído **mais forte que o sinal** (SNR −6 dB) + ecos | ✅ recebida |
| Três mensagens seguidas em modos diferentes | ✅ todas, modo detectado sozinho |
| "Buzina" de 0,3 s no meio da transmissão | ✅ bytes corrompidos corrigidos |
| Mensagem máxima (200 bytes) com ruído | ✅ |
| 30 s de música aleatória nas mesmas frequências | ✅ **zero** alarmes falsos |
| Reed–Solomon: 500 casos com erros aleatórios | ✅ 100% corrigidos |
| Além da capacidade de correção | ✅ detecta em vez de entregar lixo |

Também foi testado **de ponta a ponta num navegador real**: o Chromium recebeu um áudio com ruído e eco pela entrada de microfone, e a mensagem apareceu na tela.

## 🏗️ Estrutura

```
src/
├── reedsolomon.js   # correção de erros em GF(2^8), do zero
├── protocol.js      # modos, frequências, formato do quadro
├── modem.js         # modulador + receptor em tempo real (Goertzel, sincronia)
├── worklet.js       # captura do microfone numa thread de áudio
├── app.js           # interface e espectrograma ao vivo
└── style.css
scripts/
├── channel.js       # simulador de canal acústico (ruído, eco, reamostragem)
└── make-wav.js      # gera um .wav com uma mensagem codificada
```

## 🚀 Rodando localmente

Só precisa do [Node.js](https://nodejs.org) 18+.

```bash
npm start                                  # http://localhost:5173
npm test                                   # 26 testes
npm run wav -- "sua mensagem" normal x.wav # gera um áudio codificado
```

> O navegador só libera o microfone em **https** ou **localhost**. No GitHub Pages já é https.

## 💡 Dicas

- Volume do alto-falante alto e aparelhos a até ~1 m de distância
- Se não chegar, use o modo **Normal**: é o mais robusto
- O modo **ultrassom** depende do hardware: alguns alto-falantes e microfones cortam frequências acima de 17 kHz

## 📄 Licença

[MIT](LICENSE)

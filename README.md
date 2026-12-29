# Ringroad

A driving game drawn in characters. The planet, the road, the obstacles and the art style all follow whatever sound is playing.

**Play it: https://chewysoda.github.io/ringroad/**

The web version asks to share your screen to hear your music: choose **Entire screen** and turn on **Also share system audio**. The picture is not used, and nothing is recorded or sent anywhere. Opening a music file, the microphone and the built-in track need no sharing.

## Run it on your own computer

On Windows the local version hears your music without any sharing. Double-click `play.bat` (needs Node.js). It opens http://localhost:4173 in your browser. Use Chrome or Edge for device sound.

**Spotify or any other app:** start your music and choose "Play to this device's sound". On Windows the game listens to whatever your speakers or headphones are playing, with nothing to share or sign in to. A small helper (`native/loopback.cs`, built the first time you run the game) reads the sound and passes it to the page. Nothing is recorded or sent anywhere.

If the helper can't run, the browser asks to share your screen instead: pick **Entire screen** and turn on **Also share system audio**. The picture is not used.

## Colours

The three strongest notes pick the hues, beats turn the colour wheel, a change of section throws it somewhere new, and energy sets how vivid it gets. Press G to lock a style and use its fixed colours instead.

## Modes

Use the Mode button on the menu or the end screen. **Obstacles** is the full game. **Collect only** has no gates and no hull, so you can't wreck: follow one trail of shards, with a big gem on the kick drums. Missing one costs a step of your multiplier. Shards fill the nitro meter, and burning it pulls them to you. Press Esc and choose End run to see your score. Each mode keeps its own best score.

### Linux

```sh
git clone https://github.com/chewysoda/ringroad.git
cd ringroad
./play.sh
```

It needs Node.js 18 or newer. To hear any app, such as Spotify, it also needs `parec` and `pactl`, and either PulseAudio or PipeWire with `pipewire-pulse` (the usual setup on current distributions). Many already have them. If not:

- Debian, Ubuntu, Mint: `sudo apt install pulseaudio-utils`
- Fedora: `sudo dnf install pulseaudio-utils`
- Arch: `sudo pacman -S libpulse`

On Linux the web version can usually only hear a browser tab you share, so the local version is better for Spotify.

## Speed and hull

The more drum hits per second, the faster you drive and the closer together the gates come. Slow songs give you more room. You also keep getting faster the longer a run lasts.

Each crash costs 20 hull, and only a planet drift gives it back: hit at least 60% of the rings for 30, or all of them for a full repair.

## Drifts, dodges and nitro

- **Drift:** hold Space and swing from side to side. Points pile up while you slide and are paid when you let go. There are four levels, from Nice to Legendary (about four seconds). Each level pays faster, adds a bigger bonus and more nitro when you let go, and builds your multiplier. Switching direction counts towards the next level, and doing it on a kick drum pays much more. Crashing mid-drift keeps only half the pile.
- **Dodge:** leaving a gate's path before it reaches you pays out, and leaving at the last second pays most. Dodges within three seconds of each other chain up to x5, and dodging mid-drift counts double.
- **Nitro:** drifts and dodges fill the meter. Press Up to burn it: you go faster, score faster and smash straight through gates. Press again to save what's left.

## Keys

Arrows steer, Space drifts, Up fires nitro, Esc pauses. O starts a planet drift (it also comes up by itself): press each key as the ring closes on it. J brings a ramp (small, medium or huge, with bigger ones more likely in loud parts; press left or right in the air to barrel roll) and T brings a tunnel you can drive all the way round. V switches between the character look and the video look, G changes the art style, Q is light mode, and - / + change the grain size.

## Credits

- Car: Ferrari 458 Italia by [vicent091036](https://sketchfab.com/models/57bf6cc56931426e87494f554df1dab6), as distributed with the three.js examples. The model's Sketchfab page is no longer available. If you own it and want it removed, open an issue.
- [three.js](https://threejs.org), MIT licence.

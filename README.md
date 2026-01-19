# GPT History Visualizer

Client-side Three.js app that turns `conversations.json` into a 3D histogram of word usage over time.

## What it does

- Upload your `conversations.json` export.
- See words (ranked by overall popularity) plotted across time buckets.
- Height = count of a word in a time slice.
- Color = dominance in that time slice (log-scaled for contrast).

## How to use

1. Open `index.html` using a local server (recommended):
   ```bash
   python3 -m http.server 8000
   ```
2. Visit `http://localhost:8000`.
3. Upload your `conversations.json` file.

## Controls

- **Top words**: how many of the most-used words to show (up to 200).
- **Bucket**: time grouping (day, week, month).
- **Roles**: filter to user or assistant messages.

## Notes

- All processing happens in the browser; no data is uploaded.
- Time axis runs left to right (oldest to newest).
- Word axis runs back to front (most used to least used in the top list).

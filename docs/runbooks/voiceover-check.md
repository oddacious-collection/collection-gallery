# VoiceOver spot check on iPhone (M7 step 8; you, about 15 minutes)

Automated checks (axe) and Claude's keyboard pass find most problems, but
not how the site actually sounds. This is a short listen-through on the
phone most visitors will use. Do it on production (behind `cg-prelaunch`
until launch, signed in as usual), in Safari.

## Getting around VoiceOver (2 minutes)

- **On/off:** Settings → Accessibility → Accessibility Shortcut →
  VoiceOver; then triple-click the side button to switch it on or off.
  Practise switching it off first.
- **Swipe right / left** with one finger: next / previous thing. It reads
  each one aloud. **Double-tap** anywhere: activate the thing just read.
- **Rotor:** twist two fingers on the screen like a dial to pick
  "Headings", then swipe down / up to jump heading to heading.
- **Three-finger swipe** up / down: scroll a page.

## The checks (write down anything that sounds wrong, confusing or silent)

1. **Home page.** Swipe through the top. You should hear the site's name,
   "Collections", "All items", the search box ("Search the collection"),
   then the page heading. With the rotor on Headings, swipe down: the
   headings make sense on their own ("Collections", "Recently posted").
2. **A photo.** Open an item with several photos. Each photo is read with a
   description (its alt text), not a file name or "image". "Next photo"
   and "Previous photo" are read as buttons; after double-tapping "Next
   photo", you hear the count change ("2 / 3").
3. **The feed.** In a category (feed view), swipe past the end of one item:
   the next item's title is read as a heading, followed by its date and
   text.
4. **Like.** Double-tap Like on an item: it's read as a toggle and then
   says it's selected / liked. Nothing is read twice or left silent.
5. **Search.** Double-tap the search box, type a word you know is in a
   title, search. The results page says how many were found.
6. **Filters.** On All items, open "Filter and sort": each checkbox is read
   with its name and count ("Meteorites, 12"), and its state.
7. **Slideshow.** Start it from a category. "Pause" is read as a button;
   after double-tapping, it says "Play". Captions or titles are read as the
   slides change, not constantly interrupting.
8. **Surprise me.** Double-tap it: you land on an item and its title is
   read.
9. **Contact form.** Each field is read with its label; leave the message
   empty and send: the error is read out and says what to fix.
10. **Video** (once one is public): "Play video" is a button; captions can
    be switched on; sound starts off.

## Telling Claude

For each problem: the page, what you did, what you heard, and what you
expected. "Sounds fine" for the rest is enough. Claude fixes what's found
and adds a test where one can catch it.

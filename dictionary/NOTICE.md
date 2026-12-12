# Dictionary data notice

The dictionary data in this directory (`manifest.json` and `chunks/*.txt`) is
derived from **Open English WordNet** (2026+), created by the
Open English WordNet project and its contributors ("The Open English WordNet Team").

- Project: https://en-word.net/ and https://github.com/globalwordnet/english-wordnet
- Source file: https://en-word.net/static/english-wordnet-2026-plus.xml.gz
- Source SHA-256: `4a99c0f69d8eba54c1515fca45efcc6ef23feb8aaea832215edb1964b0d3ac72`
- License: Creative Commons Attribution 4.0 International (CC BY 4.0),
  https://creativecommons.org/licenses/by/4.0/
- Citation: John P. McCrae, Alexandre Rademaker, Francis Bond, Ewa Rudnicka and
  Christiane Fellbaum (2019). English WordNet 2019 - An Open-Source WordNet for
  English. In Proceedings of the 10th Global WordNet Conference (GWC 2019).

Open English WordNet is derived from Princeton WordNet and is distributed under
the following notice, which applies to the underlying Princeton WordNet data:

> WordNet 3.1 Copyright 2011 by Princeton University. All rights reserved.
>
> THIS SOFTWARE AND DATABASE IS PROVIDED "AS IS" AND PRINCETON UNIVERSITY MAKES
> NO REPRESENTATIONS OR WARRANTIES, EXPRESS OR IMPLIED. BY WAY OF EXAMPLE, BUT
> NOT LIMITATION, PRINCETON UNIVERSITY MAKES NO REPRESENTATIONS OR WARRANTIES
> OF MERCHANTABILITY OR FITNESS FOR ANY PARTICULAR PURPOSE OR THAT THE USE OF
> THE LICENSED SOFTWARE, DATABASE OR DOCUMENTATION WILL NOT INFRINGE ANY THIRD
> PARTY PATENTS, COPYRIGHTS, TRADEMARKS OR OTHER RIGHTS.
>
> The name of Princeton University or Princeton may not be used in advertising
> or publicity pertaining to distribution of the software and/or database.
> Title to copyright in this software, database and any associated
> documentation shall at all times remain with Princeton University and
> LICENSEE agrees to preserve same.

## Changes made

The data was converted by `tools/build-dictionary.js` from the WN-LMF XML release
into the chunked `rmdict` v1 lookup format. Changes relative to the source:

- Only lemmas, their part of speech, their listed word forms and the synset
  definitions are kept. Examples, pronunciations, relations, sense keys, ILI
  links and all other information are omitted.
- Satellite adjectives (`s`) are merged with adjectives (`a`).
- Each lemma's definitions are listed in sense order; duplicate definitions are
  removed, whitespace is collapsed and text is Unicode NFC-normalized. The few
  synsets with several definitions have them joined with "; ".
- Entries are indexed by a normalized lookup key (lowercased; edge punctuation
  removed). Irregular inflections and variant spellings listed as word forms
  (for example "went" for "go") are added as extra keys that repeat the
  definitions of their lemma.
- A short curated list of irregular inflections that the source does not list
  (for example "people" for "person" and "sooner" for "soon") is added the
  same way, and spurious word forms ("singing" for "singe") are removed; see
  `tools/word-forms.tsv`.
- Entries with the same lookup key are merged into one record and the records
  are distributed over hashed chunk files.

These changes are not endorsed by the Open English WordNet project or Princeton
University.

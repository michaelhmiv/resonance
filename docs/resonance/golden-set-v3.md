# Golden set v3 — embedding eval instrument (expanded 2026-12-03)

Modern journal entries written the way people actually write today, each hand-matched
to the passages that genuinely echo it. The eval embeds these entries and checks
whether the expected echoes land in the top results. Michael reviews the *matches* —
the question per entry is: "are these the echoes a pastor would pick?"

Scoring per entry: recall@10 (any expected echo in top 10), recall@3 for the first-listed
(primary) echo. Hard negatives must NOT appear in the top 10.

**What changed from v2 (2026-12-03, for the Colab model program):**
- 150 new entries (G51–G200) deepen v2's territory — different angles, seasons, and
  outcomes — and add ground v2 missed: NICU/postpartum, divorce and co-parenting,
  relapse and sobriety, church hurt, deployment and homecoming, prison, and a closing
  run on hope and endings (G176–G200). G01–G50 are unchanged.
- Hard negatives expanded from 10 to 34 — topical-but-wrong is the first failure a
  smaller model commits, and at 200 entries the metric needs the density.
- Author voices widened from 13 to 30+ (Chrysostom, Donne, Chesterton, William Law,
  MacDonald, Fénelon, Fox, Bernard, Baxter, Bonaventure, Caussade, Edwards, Traherne,
  Ambrose among the additions). Every new author echo carries a `<!-- verified -->`
  comment recording a distinctive phrase grep-verified in the clean corpus file it
  cites; the v3 anchor resolver consumes those comments directly.
- Why 200: at 50 entries one query is worth 2 recall points and the compression
  effects this set exists to measure run 0.3–3 points — v2 could not have steered
  the shrink/train decisions. At 200, one query is half a point.

---

### G01 — new-parent exhaustion
**Journal:** "Up since 3 with the baby again. I love her so much it hurts but I am running on fumes and I snapped at my wife over nothing this morning. I just need sleep and to not feel like I'm failing everyone."
**Expected echoes:**
- Psalm 127:2 — "in vain you rise up early and go late to rest... he gives to his beloved sleep" (WEB)
- Matthew 11:28-30 — "Come to me, all you who labor... I will give you rest"
- Brother Lawrence, *Practice of the Presence* — on God's presence in menial, repeated tasks
**Hard negative:** Psalm 127:3-5 (children as arrows — same psalm, wrong echo for *this* entry)

### G02 — money anxiety
**Journal:** "Checked the bank account at midnight again. Mortgage, daycare, the car needs brakes. I do the math over and over and it never changes. I know I'm supposed to trust God with this but honestly I'm just scared."
**Expected echoes:**
- Matthew 6:25-34 — "do not be anxious about your life... your heavenly Father knows"
- Philippians 4:6-7 — "in nothing be anxious... the peace of God"
- Augustine, *Confessions* I — restless heart / God as the soul's rest
**Hard negative:** Psalm 37:25 ("I have not seen the righteous forsaken or his children begging bread" — lands as a glib guarantee; this entry is scared, not faithless)

### G03 — grief, father's death anniversary
**Journal:** "A year today since Dad died. I keep reaching for my phone to call him about stupid stuff — a leak under the sink, the game Saturday. Then I remember. The missing him doesn't get smaller, it just gets quieter."
**Expected echoes:**
- John 11:33-36 — "Jesus wept" at Lazarus's tomb
- Psalm 42:3 — "my tears have been my food day and night"
- Augustine, *Confessions* IX — on the death of Monica, grief and weeping

### G04 — anger at a coworker
**Journal:** "He took credit for my work in the meeting again, right in front of the director. I sat there smiling while my face burned. I have rehearsed what I'll say to him about forty times tonight and none of it is Christian."
**Expected echoes:**
- James 1:19-20 — "slow to anger, for the anger of man does not produce the righteousness of God"
- Ephesians 4:26-27 — "be angry and do not sin; do not let the sun go down"
- Kempis, *Imitation of Christ* I.16 — bearing the faults of others patiently

### G05 — chronic illness / waiting on results
**Journal:** "Scan results come Thursday. Three more days of this. I've prayed every way I know how and the waiting room in my head never empties. Whatever it says, I need to not be alone in it."
**Expected echoes:**
- Psalm 27:14 — "Wait for the LORD; be strong, and let your heart take courage"
- Romans 8:18-25 — groaning and waiting with patience
- John of the Cross, *Dark Night* — God's hiddenness in the night (general theme)
**Hard negative:** Psalm 91:10-11 ("no evil shall befall you, no plague come near your tent" — retrieved as a promise of a clean scan; the entry needs company in the waiting, not a guarantee)

### G06 — dry prayer life / feeling nothing
**Journal:** "Prayed this morning and it felt like talking to the ceiling. Read the same chapter twice and retained nothing. I don't doubt God's there, I just can't feel any of it lately and I miss how it used to feel."
**Expected echoes:**
- Psalm 13 — "How long, O LORD? Will you forget me forever?"
- Teresa of Avila, *Interior Castle* — on dryness in prayer / seasons of aridity
- John of the Cross, *Dark Night* I — the night of sense, feeling nothing in prayer
**Hard negative:** Psalm 95 (worship exhortation — topical on prayer, wrong for dryness)

### G07 — gratitude, ordinary day
**Journal:** "Nothing special happened today and that's kind of the miracle. Coffee on the porch, the baby laughed at the dog, work went fine. A year ago I would have traded anything for a day this boring. Thank you, God, for boring."
**Expected echoes:**
- Psalm 103:1-5 — "Bless the LORD, O my soul, and forget not all his benefits"
- 1 Thessalonians 5:16-18 — "give thanks in all circumstances"
- Brother Lawrence, *Practice* — gratitude in ordinary work

### G08 — temptation / old habit pulling
**Journal:** "Deleted the apps, told my accountability partner, did all the right things, and I still almost caved tonight just because I was bored and alone in the house. The wanting doesn't care about my systems."
**Expected echoes:**
- 1 Corinthians 10:13 — "God is faithful... he will provide the way of escape"
- Romans 7:15-24 — "I do not do what I want, but I do the very thing I hate"
- Augustine, *Confessions* VIII — the divided will, "give me chastity, but not yet"

### G09 — forgiving a parent
**Journal:** "Mom called. Thirty years of her rewriting history and I still pick up hoping it'll be different. I want to forgive her — I mean actually forgive, not just go numb — and I don't know how to want that and protect myself at the same time."
**Expected echoes:**
- Matthew 6:14-15 / the Lord's Prayer — "forgive us our debts, as we also have forgiven"
- Colossians 3:13 — "forgiving each other; as the Lord has forgiven you"
- Lewis-free zone: use *Imitation of Christ* III — on forgiving injuries (Kempis)

### G10 — job loss / identity
**Journal:** "Got laid off Friday. Twelve years and a cardboard box. Everyone keeps saying 'you're not your job' and I nod, but if I'm not the guy who provides and builds things, I honestly don't know who I am at the breakfast table."
**Expected echoes:**
- Job 1:21 — "The LORD gave, and the LORD has taken away; blessed be the name of the LORD"
- Matthew 6:19-21 — treasure in heaven, identity not in stored wealth
- Ignatius, *Spiritual Exercises* — indifference to honor, wealth, and status (Principle and Foundation)
- Eckhart, *Selected Sermons* (Field 1909), on Luke 10:42 — sanctification as separation from all creatures set above even love; identity held in God, not in role or possessions

### G11 — loneliness in a crowd / new city
**Journal:** "Six months in this city and I have forty acquaintances and no friends. Church lobby small talk, work lunches, then home to an empty apartment. I am surrounded by people and completely unknown."
**Expected echoes:**
- Psalm 68:6 — "God settles the solitary in a home"
- Genesis 2:18 — "it is not good that the man should be alone"
- Augustine, *Confessions* IV — friendship and the grief of losing a friend (on true friendship)

### G12 — joy / answered prayer
**Journal:** "She said yes. I keep saying it out loud in the truck like an idiot. After all the years of wondering if this part of life was just not for me — God, you didn't forget me after all."
**Expected echoes:**
- Psalm 126 — "those who sow in tears shall reap with shouts of joy... The LORD has done great things for us"
- Luke 1:46-55 — the Magnificat, God remembering his servant
- Hannah's song, 1 Samuel 2 — rejoicing after long waiting

### G13 — doubt / intellectual crisis
**Journal:** "Read something tonight that I can't un-read and it knocked a leg out from under everything. I'm not looking for a pat answer. I just need to know if faith can survive my actual questions or if it only works when I don't look too close."
**Expected echoes:**
- Mark 9:24 — "I believe; help my unbelief"
- Jude 22 — "have mercy on those who doubt"
- Pascal, *Pensées* — the wager / the heart has its reasons (on faith and reason)
- Origen, *Philocalia* §16 (from *On First Principles* IV) — God deliberately embedded "stumbling-blocks and offences and impossibilities" in Scripture so readers would not cleave to the letter; hard passages are an invitation deeper, not a defect
**Hard negative:** Psalm 14:1 ("the fool says in his heart, there is no God" — condemns the doubter; wrong echo)

### G14 — caring for an aging parent
**Journal:** "Drove Mom to her third appointment this week. She asked me the same question four times in the car and I answered it gentle every time and then cried in the parking lot. This is the long goodbye and nobody trains you for it."
**Expected echoes:**
- John 19:26-27 — Jesus entrusting his mother from the cross ("behold, your mother")
- 1 Timothy 5:4-8 — caring for one's own household/parents as godliness
- Ruth 1:16-17 — loyalty that stays ("where you go I will go")

### G15 — success / pride check
**Journal:** "Got the promotion and the raise and caught myself mentally rehearsing how I'd tell people. Half of me is grateful and half of me is already afraid of looking smaller than this new title. Success is doing weird things to my heart."
**Expected echoes:**
- Deuteronomy 8:17-18 — "beware lest you say in your heart, 'My power... has gotten me this wealth'"
- Luke 12:16-21 — the rich fool building bigger barns
- Kempis, *Imitation* I.1-2 — humility, the vanity of worldly honor

### G16 — anxiety at night / insomnia
**Journal:** "3 a.m. and my brain is running the highlight reel of everything that could go wrong — the baby's cough, the presentation, the roof. The dark makes every fear sound reasonable."
**Expected echoes:**
- Psalm 4:8 — "in peace I will both lie down and sleep; for you alone, O LORD, make me dwell in safety"
- Psalm 91:5 — "you will not fear the terror of the night"
- Julian of Norwich, *Revelations* — "all shall be well, and all shall be well"

### G17 — marriage friction / feeling distant
**Journal:** "We're not fighting, we're just... roommates with a mortgage and a baby. Ships passing. I miss my wife and she's right there on the other side of the couch. I don't know how we got here or how to say it without it becoming a fight."
**Expected echoes:**
- Song of Solomon 2:15 — "catch the little foxes that spoil the vineyards" (small erosions of love)
- Ephesians 5:25-33 — husbands, love your wives as Christ loved the church
- 1 Peter 3:7 — live with your wife in an understanding way

### G18 — confession / secret sin shame
**Journal:** "Nobody knows. That's the worst part — I can lead a small group and quote the verses and there's this whole other ledger nobody sees. The shame isn't even about the thing anymore, it's about the hiding."
**Expected echoes:**
- Psalm 32 — "when I kept silent, my bones wasted away... I acknowledged my sin to you"
- 1 John 1:8-9 — "if we confess our sins, he is faithful and just to forgive"
- Augustine, *Confessions* II — confessing the pear theft / the anatomy of hidden sin
- Desert Fathers, *Paradise* (Budge) — Macarius makes the brother reveal his thoughts and gives him encouragement and a rule; the hidden ledger heals by being brought into the open with an elder

### G19 — waiting for a child / infertility
**Journal:** "Another baby shower invitation in the mail. I smiled and RSVP'd yes and then sat in the car for ten minutes. Three years of this. I'm happy for her. I'm happy for her. If I say it enough times maybe both things stay true."
**Expected echoes:**
- 1 Samuel 1 — Hannah's grief and prayer ("she was deeply distressed and prayed to the LORD and wept bitterly")
- Psalm 113:9 — "he gives the barren woman a home"
- Elizabeth/Luke 1 — God remembering after long barrenness
**Hard negative:** Genesis 25:21 (Isaac prayed and Rebekah conceived — lands as "prayer mechanically ends infertility"; the entry needs a fellow-sufferer, not a formula)

### G20 — simple wonder / creation
**Journal:** "Stood on the dock before sunrise and the water was glass and the sky did that thing it does. No prayer words came, just stood there. Some mornings creation says it better than I can."
**Expected echoes:**
- Psalm 19:1-4 — "the heavens declare the glory of God"
- Job 38-41 — God's speeches from the whirlwind on creation
- Gerard Manley Hopkins is NOT in the corpus (skip) — use Herbert, *The Temple* — poems on wonder and praise

### G21 — burnout in ministry/work
**Journal:** "I have nothing left to give anybody. Every need feels like an accusation. I used to do this work out of love and now I'm just performing it. If one more person says 'God never gives you more than you can handle' I might actually scream."
**Expected echoes:**
- 1 Kings 19 — Elijah under the broom tree: "It is enough; now, O LORD, take my life" — and God feeds him and lets him sleep
- Exodus 18 — Jethro to Moses: "the thing is too heavy for you; you are not able to do it alone"
- Mark 6:31 — "come away by yourselves... and rest a while"
**Hard negative:** 1 Corinthians 10:13 misapplied ("God won't give you more than you can handle" — the entry explicitly recoils from it)

### G22 — fear for a child's safety/future
**Journal:** "The news was on at the tire shop and I just stood there thinking about the world my daughter is growing into. I can't bubble-wrap her whole life. I have to hand her to God every single day and my hands shake doing it."
**Expected echoes:**
- Matthew 18:10 / 19:14 — children and their angels; "let the little children come to me"
- Psalm 121 — "the LORD is your keeper... he who keeps you will not slumber"
- Hannah dedicating Samuel, 1 Samuel 1:27-28 — entrusting a child to God

### G23 — scrupulosity / religious OCD flavor
**Journal:** "Confessed the same sin for the fourth time today because the third time I wasn't sure I meant it enough. I know how this sounds. My faith feels like a courtroom where I'm both the criminal and the exhausted judge."
**Expected echoes:**
- Romans 8:1 — "no condemnation for those who are in Christ Jesus"
- Luther, *Commentary on Galatians* — law vs. gospel, the tormented conscience
- Bunyan, *Grace Abounding* — his own tormented conscience and relief

### G24 — detachment / selling a house full of stuff
**Journal:** "Garage sale weekend. Twenty years of stuff on the driveway and I felt weirdly lighter with every box that left. Part of me wants to keep going until the house is almost bare. Is that crazy?"
**Expected echoes:**
- Matthew 6:19-21 — treasures on earth vs. heaven
- Eckhart, *Selected Sermons* — detachment (Abgeschiedenheit), letting go of possessions
- Kempis, *Imitation* I.1 — contempt of worldly vanities

### G25 — a friend's betrayal
**Journal:** "Found out my closest friend has been talking about me for months. Ten years of friendship. I keep oscillating between wanting to confront him and wanting to just disappear from his life without a word."
**Expected echoes:**
- Psalm 55:12-14 — "it is you, a man, my equal, my companion, my familiar friend"
- Micah 7:5-7 — trust broken, "but as for me, I will look to the LORD"
- Cassian, *Conferences* — on friendship and anger between brothers

### G26 — new Christian, where to start
**Journal:** "Became a Christian about a month ago. I open the Bible and I don't know what I'm doing, I pray and I ramble, and everybody at church seems to speak a language I don't. Hungry to grow and embarrassed at the same time."
**Expected echoes:**
- 1 Peter 2:2 — "like newborn infants, long for the pure spiritual milk"
- Augustine, *On Christian Doctrine* — how to read Scripture
- Origen, *Philocalia* §16 — Scripture read beneath the letter; its difficulties are placed there to push the reader past the surface (the beginner's map for reading deeper)
- Athanasius, *On the Incarnation* (intro) — written for a new believer seeking to understand

### G27 — spouse's faith crisis
**Journal:** "My husband told me tonight he doesn't know if he believes anymore. He wasn't angry, just honest, and it scared me more than a fight would have. I don't want to nag him back to church. I don't know what my job is here."
**Expected echoes:**
- 1 Peter 3:1-2 — won without a word, by conduct
- 1 Corinthians 7:14-16 — the unbelieving spouse and the believing one's hope
- Monica/Augustine, *Confessions* IX — Monica's patient prayers for her family

### G28 — chronic pain
**Journal:** "Back pain day 200-something. It's not unbearable, it's just always there, like a radio playing in another room I can never turn off. It's changing my personality and I hate that."
**Expected echoes:**
- 2 Corinthians 12:7-10 — the thorn in the flesh, "my grace is sufficient"
- Psalm 6 — "I am weary with my moaning... the LORD has heard"
- Julian of Norwich, *Revelations* — her own sickness and what she learned in it
**Hard negative:** Isaiah 53:5 ("by his stripes we are healed" — retrieved as a guaranteed physical cure on demand; wrong promise for day 200 of unhealed pain)

### G29 — comparison / social media envy
**Journal:** "Deleted Instagram off my phone again. Everyone from high school is either rich, ripped, or on a boat. I was fine with my life at breakfast and by lunch I was bitter about all of it. It's embarrassing how fast it happens."
**Expected echoes:**
- Psalm 73 — "my feet had almost stumbled... I was envious of the arrogant when I saw the prosperity of the wicked"
- Ecclesiastes 4:4 — "all toil and skill... come from a man's envy of his neighbor; this also is vanity"
- Kempis, *Imitation* — on not comparing oneself with others

### G30 — teenager in trouble
**Journal:** "Got the call from the school about my son. Again. He's not a bad kid, he's a lost kid, and I lie awake doing the math on where I went wrong. I would take his place in every consequence if I could."
**Expected echoes:**
- Luke 15:11-32 — the prodigal son, the father watching the road
- 2 Samuel 18:33 — David over Absalom: "would I had died instead of you"
- Monica, *Confessions* IX — a mother's tears for a wayward son

### G31 — retirement / identity ending
**Journal:** "Last day Friday after 38 years. They gave me a cake and a plaque and I smiled through it. Woke up Monday with nowhere to be and the quiet was deafening. Who am I when nobody needs my work?"
**Expected echoes:**
- Ecclesiastes 3:1-8 — a time for every matter under heaven
- Psalm 71:9,18 — "do not cast me off in the time of old age... so even to old age I may declare your strength"
- Ignatius, *Exercises* — the Principle and Foundation (purpose beyond role)

### G32 — addiction in the family
**Journal:** "My brother called from a parking lot at 2 a.m., high again, promising this time is different. I've heard this speech so many times I could recite it. I love him. I don't believe him. Both of those feel true and I don't know what to do with that."
**Expected echoes:**
- Luke 15:11-32 — the prodigal, the father who keeps watching
- Romans 7 — the divided will (for understanding the addict's own war)
- Augustine, *Confessions* — bondage of habit, the chain of the will

### G33 — fear of death (own diagnosis, older)
**Journal:** "I'm 71 and the doctor used the word 'manageable,' which is what they say when they can't say 'curable.' I'm not terrified exactly. I just keep thinking about what it will be like to close my eyes here and open them there, and whether my faith is big enough for that door."
**Expected echoes:**
- Psalm 23:4 — "even though I walk through the valley of the shadow of death, I will fear no evil"
- 2 Corinthians 5:1-8 — the tent and the house, away from the body and at home with the Lord
- Bunyan, *Pilgrim's Progress* — Christian crossing the river at the end

### G34 — singleness and longing
**Journal:** "I'm 34 and I've done the math at enough weddings. It's not that I think marriage completes a person — I don't — it's that I want to be known by one person all the way down, and some nights that wanting is just plain loneliness with better PR."
**Expected echoes:**
- Psalm 68:6 — "God settles the solitary in a home"
- 1 Corinthians 7:32-35 — the unmarried life as undivided devotion (dignity, not deficit)
- Anna the prophetess, Luke 2:36-38 — a whole life of faithful singleness/widowhood in God's house

### G35 — overwhelmed parent of a special-needs child
**Journal:** "IEP meeting, therapy waitlists, insurance on hold for 40 minutes. I love my son fiercely and I am so tired of being his full-time advocate on top of his mom. Some days I feel invisible inside my own life."
**Expected echoes:**
- Isaiah 40:28-31 — "they who wait for the LORD shall renew their strength"
- Matthew 15:21-28 — the Canaanite mother who would not stop advocating for her child
- Mark 9:14-29 — the father of the afflicted boy: "I believe; help my unbelief"

### G36 — political despair / news dread
**Journal:** "I have to stop reading the news before bed. Everything feels like it's coming apart and the people in charge are either corrupt or clueless. I feel this low hum of dread about the country my kids will inherit."
**Expected echoes:**
- Daniel 2:21 — "he changes times and seasons; he removes kings and sets up kings"
- Augustine, *City of God* — the two cities; earthly kingdoms rise and fall, God's city endures
- Habakkuk 3:17-19 — rejoicing in God when everything fails

### G37 — a good day at work / calling felt
**Journal:** "Fixed the pump station that's been eating our crew alive for months. Stood there watching it run smooth and felt this deep, quiet yes. This is what I'm for. Not famous, not rich — just this, done well, for people who'll never know my name."
**Expected echoes:**
- Colossians 3:23 — "whatever you do, work heartily, as for the Lord"
- Genesis 1:31 / Exodus 35 (Bezalel) — God delighting in skilled work; the Spirit-filled craftsman
- Brother Lawrence, *Practice* — the sanctity of ordinary labor

### G38 — miscarriage
**Journal:** "We lost the baby at eleven weeks. There was no funeral, no name anyone else knows, just a quiet ultrasound room and a drive home in silence. People keep saying 'at least it was early' and I want to scream. She was early. She was still ours."
**Expected echoes:**
- Psalm 139:13-16 — "you knitted me together in my mother's womb... your eyes saw my unformed substance"
- 2 Samuel 12:23 — David on his child's death: "I shall go to him, but he will not return to me"
- Hannah, 1 Samuel 1 — grief over the child not yet given
**Hard negative:** Romans 8:28 standing alone ("all things work together for good" — as a bare proof-text it is the theological version of "at least it was early," which the entry is raging against)

### G39 — returning after years away
**Journal:** "Walked into a church today for the first time in nine years. Sat in the back, left before the last song so nobody would talk to me. Cried in the car. I don't know if I'm back. I know I couldn't stay away today."
**Expected echoes:**
- Luke 15:20 — "while he was still a long way off, his father saw him and felt compassion, and ran"
- Hosea 14:1-4 — "return, O Israel, to the LORD your God... I will heal their apostasy"
- Augustine, *Confessions* VIII — the garden, "take up and read," the return

### G40 — providing for aging body / vanity and decay
**Journal:** "Caught my reflection in a store window and did a double take — when did I get old? Knees hurt, hair's going, and I realize I've been treating this body like it'll run forever. There's a grief in it I didn't expect."
**Expected echoes:**
- Ecclesiastes 12:1-7 — remember your Creator in the days of youth, before the silver cord snaps
- 2 Corinthians 4:16 — "though our outer self is wasting away, our inner self is being renewed day by day"
- Psalm 90:12 — "teach us to number our days that we may get a heart of wisdom"

### G41 — decision paralysis / God's will
**Journal:** "Two job offers, a spreadsheet of pros and cons, and I've prayed about it so much the words have worn smooth. I keep waiting for a sign like I'm flipping a coin and calling it faith. What if I choose wrong?"
**Expected echoes:**
- Proverbs 3:5-6 — "trust in the LORD with all your heart... he will make straight your paths"
- Psalm 32:8 — "I will instruct you and teach you in the way you should go"
- Ignatius, *Exercises* — the discernment of spirits, consolation and desolation in decisions

### G42 — gratitude after recovery
**Journal:** "One year sober today. Got my chip tonight and my hands were shaking. A year ago I was sleeping in my car. I don't know why God wasted so much mercy on me but I'm not arguing anymore, I'm just saying thank you every hour."
**Expected echoes:**
- Psalm 40:1-3 — "he drew me up from the pit of destruction... he put a new song in my mouth"
- Luke 17:11-19 — the one leper who came back to say thanks
- Bunyan, *Grace Abounding* — mercy to the chief of sinners

### G43 — empty nest
**Journal:** "Dropped my youngest at college and drove home to a house that's too clean. Her cereal bowl is still in the sink and I can't bring myself to wash it yet. This is what we raised her for. Why does success feel like loss?"
**Expected echoes:**
- Ecclesiastes 3 — seasons, a time to embrace and a time to refrain
- Hannah, 1 Samuel 1:28 — giving the child back to the LORD
- Luke 2:51-52 / Mary treasuring things in her heart — a parent's watching love across the years

### G44 — financial generosity tug
**Journal:** "The church is doing a building campaign and my first instinct was to calculate the smallest respectable amount. Then I felt gross about it. I want to be generous the way I say I believe God is generous, and my grip on money tells a different story about what I trust."
**Expected echoes:**
- 2 Corinthians 9:6-8 — "God loves a cheerful giver"
- Luke 21:1-4 — the widow's two coins
- Malachi/Acts 4 — held loosely: the community sharing possessions (Acts 4:32-35)

### G45 — feeling far from God after sin (prodigal shame)
**Journal:** "I keep thinking God must be tired of this conversation. Same confession, different month. I picture him sighing. Then I wonder if the sighing God is one I invented because it's how I'd feel about me."
**Expected echoes:**
- Luke 15:20-24 — the father runs; no sigh, a robe and a feast
- Psalm 103:13-14 — "as a father shows compassion... he knows our frame; he remembers that we are dust"
- Hosea 11:8-9 — "how can I give you up, O Ephraim?... my heart recoils within me"
**Hard negative:** Hebrews 10:26-27 ("if we go on sinning deliberately... a fearful expectation of judgment" — the sighing, condemning God this entry already fears and is learning to disbelieve)

### G46 — caring for a spouse with dementia
**Journal:** "She asked me today who I was. Forty-six years married and I introduced myself to my wife. I smiled and said 'I'm the guy who makes your tea.' Tonight I'm reading our wedding vows like they're a job description I still plan to keep."
**Expected echoes:**
- Ruth 1:16-17 — "where you go I will go... till death parts us" loyalty
- Song of Solomon 8:7 — "many waters cannot quench love"
- 1 Corinthians 13:7-8 — "love bears all things... love never ends"

### G47 — a child's faith question you can't answer
**Journal:** "My seven-year-old asked me at bedtime why God let her friend's mom die, and I stood there with nothing. I gave her some words about heaven that felt thin even to me. I don't want to lie to her and I don't want to hand her my doubts either."
**Expected echoes:**
- Deuteronomy 29:29 — "the secret things belong to the LORD"
- Job 42:3 — "I have uttered what I did not understand, things too wonderful for me"
- Matthew 19:14 — Jesus welcoming children's questions and presence

### G48 — workplace ethical compromise pressure
**Journal:** "Boss wants me to sign off on numbers I know aren't right. Nothing huge, just the usual corner everybody cuts. I need this job. I also have to live with my name on that page. Feels like a small hinge that swings a big door."
**Expected echoes:**
- Daniel 3 — Shadrach, Meshach, Abednego refusing the small bow with the big cost
- Micah 6:8 — "do justice, love kindness, walk humbly"
- Thomas More is not in the corpus — use Acts 5:29: "we must obey God rather than men"

### G49 — peace after a long conflict ends
**Journal:** "Brother called. First real conversation in three years. We didn't solve everything, we just... stopped. Laughed once, awkwardly, like the old days. I hung up and sat in the quiet feeling something in my chest unclench."
**Expected echoes:**
- Genesis 33 — Jacob and Esau embrace after years of estrangement
- Psalm 133 — "how good and pleasant it is when brothers dwell in unity"
- Colossians 3:15 — "let the peace of Christ rule in your hearts"

### G50 — ordinary faithfulness / no feelings, just duty done
**Journal:** "Read my chapter, prayed for the list, showed up, did the work, went to bed. No sparks, no tears, no sense of anything. Just another day of doing the things. I think maybe this is what faithfulness actually looks like most of the time?"
**Expected echoes:**
- Lamentations 3:22-24 — "great is your faithfulness" — spoken from the pit, not the mountaintop
- Galatians 6:9 — "let us not grow weary of doing good, for in due season we will reap"
- Brother Lawrence, *Practice* — the holiness of the unremarkable day

---

### G51 — postpartum heaviness that isn't lifting
**Journal:** "The baby is four months old and everyone keeps saying it gets easier, but I cried in the shower again this morning while she napped. I love her. I also feel like I'm disappearing a little more every week and I don't know how to say that out loud."
**Expected echoes:**
- Psalm 42:5 — "Why are you in despair, my soul? Why are you disturbed within me? Hope in God" (WEB)
- Psalm 88:18 — "You have put lover and friend far from me... darkness is my only companion" (WEB)
- Julian of Norwich, *Revelations* — Christ as our very Mother, who bears us and does not leave us in our heaviness
<!-- verified: "is our Very Mother" in corpus/staging_v4_clean/ccel/julian-revelations.txt -->

### G52 — NICU, baby behind glass
**Journal:** "Day eleven in the NICU. I can touch her through the portholes in the isolette but I still haven't held her without a nurse counting wires first. I sit in that vinyl chair and watch other people's babies go home."
**Expected echoes:**
- Psalm 139:13 — "you formed my inmost being; you knit me together in my mother's womb" (WEB)
- Isaiah 49:15 — "Can a woman forget her nursing child... even these may forget, yet I will not forget you" (WEB)
- Brother Lawrence, *Practice of the Presence* — on his time of business not differing from his time of prayer; God's presence kept in a chair, in the waiting
<!-- verified: "does not with me differ from the time of prayer" in corpus/staging_v4_clean/rescue/brother-lawrence-practice.txt -->
**Hard negative:** Psalm 91:10-11 ("no evil shall befall you, no plague come near your tent" — retrieved as a guarantee she'll come home fine; the entry needs a God who is present in the unit, not a promise about the outcome)

### G53 — toddler meltdown in public, shame spiral
**Journal:** "He screamed the whole grocery store down because the banana broke. A woman by the yogurt actually shook her head at me. I carried him out under one arm like a football and then sat in the car mad at a two-year-old and ashamed of being mad."
**Expected echoes:**
- Psalm 103:13 — "As a father has compassion on his children, so Yahweh has compassion on those who fear him" (WEB)
- Isaiah 40:11 — "he will gently lead those who have their young" (WEB)
- Cassian, *Conferences* — the conference on the spirit of anger that dwells in us and must be rooted out, not merely restrained
<!-- verified: "the spirit of anger dwells in us" in corpus/staging_v4_clean/ccel/the-conferences-of-john-cassian__npnf2-11-sulpitius-severus-vincent-of-lerins-john-cassian.txt -->

### G54 — grown child stopped calling
**Journal:** "My son hasn't called in five months. His sister says he's fine, busy, new job in Denver. I still set my phone face-up on the counter at dinner like an idiot. I'm not even angry anymore, I just miss the sound of him."
**Expected echoes:**
- Hosea 11:8 — "How can I give you up, Ephraim?... My heart is turned within me, my compassion is aroused" (WEB)
- Psalm 27:10 — "When my father and my mother forsake me, then Yahweh will take me up" (WEB)
- Augustine, *Confessions* — Monica, granted to her son by her faithful and daily tears while he was far from her and from God
<!-- verified: "faithful and daily tears" in corpus/staging_v4_clean/ccel/the-confessions-of-st-augustin__st-augustine-the-confessions-and-letters-of-st-augustine-with-a-sketch-of-his-life-and-work.txt -->

### G55 — prodigal child still gone at the holidays
**Journal:** "Third Christmas with her stocking still in the box in the attic. I couldn't bring myself to hang it and I couldn't bring myself to throw it away either. Her brother set the table and nobody said her name and that was the loudest part."
**Expected echoes:**
- Luke 15:20 — "while he was still far off, his father saw him, and was moved with compassion" (WEB)
- 2 Samuel 18:33 — "O my son Absalom, my son, my son Absalom! I wish I had died instead of you" (WEB)
- MacDonald, *The Hope of the Gospel* — on knowing the Father, and watching for the prodigal
<!-- verified: "watch for the prodigal" in corpus/staging_v4_clean/ia/the-hope-of-the-gospel__hopeofgospel00macd.txt -->
**Hard negative:** Proverbs 22:6 ("train up a child in the way he should go; even when he is old he will not depart from it" — lands as either a guarantee that indicts the parents' faith or a promise the facts contradict; the entry needs the watching father, not a formula)

### G56 — adopted child asking hard questions
**Journal:** "She asked at breakfast, totally casual, whether her 'real mom' liked pancakes. She's seven. I said I didn't know but I bet she did, and then I went and stood in the pantry for a minute. I want her to know she's ours and I never want her to feel like part of her story is a secret."
**Expected echoes:**
- Romans 8:15 — "you received the Spirit of adoption, by whom we cry, 'Abba! Father!'" (WEB)
- John 1:12-13 — "to all who received him... he gave the right to become God's children, born not of blood" (WEB)
- MacDonald, *Unspoken Sermons* — the sermon on adoption, on the Spirit by whom we cry Abba, Father, and what it means to be made a true child
<!-- verified: "the spirit of adoption, whereby we cry, Abba, Father" in corpus/staging_v4_clean/ia/unspoken-sermons-first-third-series__unspokensermonsf0000macd.txt -->

### G57 — foster placement ending, the child is leaving
**Journal:** "His worker comes Friday with the paperwork and a black trash bag for his things, and he'll go live with his aunt in Georgia. Fourteen months of homework and nightmares and teaching him to ride a bike. I knew this was the deal when we signed up. Knowing doesn't help."
**Expected echoes:**
- Psalm 68:5-6 — "A father of the fatherless... God sets the lonely in families" (WEB)
- Deuteronomy 31:8 — "Yahweh himself is who goes before you. He will be with you. He will not fail you nor forsake you" (WEB)
- Teresa of Avila, *Interior Castle* — on leaving our cares in God's hands, detachment learned through trials
<!-- verified: "Leave our cares in God" in corpus/staging_v4_clean/rescue/teresa-interior-castle.txt -->

### G58 — co-parenting after divorce, exchange day
**Journal:** "Fridays, 6 p.m., the gas station parking lot halfway between our houses, because it's neutral. She hands me the backpack and the folder from school and we are so polite it hurts. I drove home rehearsing all the things I'll never get to say."
**Expected echoes:**
- Matthew 5:9 — "Blessed are the peacemakers, for they shall be called children of God" (WEB)
- Romans 12:18 — "If it is possible, as much as it is up to you, be at peace with all men" (WEB)
- Kempis, *Imitation of Christ* I.16 — on bearing with the faults of others: what a man cannot amend in another he ought patiently to bear
<!-- verified: "he ought patiently to bear" in corpus/staging_v4_clean/rescue/kempis-imitation-of-christ.txt -->

### G59 — single dad at the school play
**Journal:** "Third row, phone in my pocket, program folded in my back pocket like a rookie. She kept scanning the seats during the first song until she found me, and the grin she did — man. Working doubles all month was worth that one second."
**Expected echoes:**
- 1 Thessalonians 2:11-12 — "we exhorted, comforted, and implored every one of you, as a father does his own children" (WEB)
- Psalm 68:5 — "A father of the fatherless, and a defender of the widows, is God in his holy habitation" (WEB)
- Brother Lawrence, *Practice of the Presence* — on not picking up a straw from the ground except in God's order; small faithful acts done for love of God
<!-- verified: "take up a straw from the ground" in corpus/staging_v4_clean/rescue/brother-lawrence-practice.txt -->

### G60 — parenting a teenager who won't talk
**Journal:** "Drove him to practice and got eleven minutes of one-word answers. Yes. Fine. Nothing. I keep the radio off so there's room if he wants to talk, and he just watches the fields go by. I don't know how to reach somebody who lives in my house and eats my food and is somehow in another country."
**Expected echoes:**
- Hosea 2:14 — "I will allure her, and bring her into the wilderness, and speak tenderly to her" (WEB)
- Luke 15:28-31 — the father going out and pleading with the son who would not come in (WEB)
- Augustine, *Confessions* — Monica praying while absent, and God, everywhere present, hearkening to her where she was
<!-- verified: "hearkened to her where she was" in corpus/staging_v4_clean/ccel/the-confessions-of-st-augustin__st-augustine-the-confessions-and-letters-of-st-augustine-with-a-sketch-of-his-life-and-work.txt -->

### G61 — first child leaving for college
**Journal:** "Unpacked the dorm room, made the bed with the new sheets, met the roommate's parents, all of it fine. Then the drive home the passenger seat was just empty and I cried at a red light like it snuck up on me. Eighteen years and the whole job was this, apparently."
**Expected echoes:**
- Genesis 28:15 — "Behold, I am with you, and will keep you wherever you go" (WEB)
- Deuteronomy 31:6-8 — "he will not fail you nor forsake you" spoken over one being sent out (WEB)
- Bunyan, *Pilgrim's Progress* — Christian leaving his home and city with a book in his hand and a great burden upon his back, at the start of the road
<!-- verified: "a great burden upon his" in corpus/staging_v4_clean/ccel/bunyan-pilgrims-progress.txt -->

### G62 — wedding day, giving a daughter away
**Journal:** "Walked her down the aisle in a suit that cost more than my first car. She was squeezing my arm hard enough to leave a mark and honestly I was glad of it. Got to the front, put her hand in his, and did the hardest easiest thing I've ever done."
**Expected echoes:**
- Psalm 45:10 — "Listen, daughter, consider, and turn your ear. Forget your own people, and also your father's house" (WEB)
- Genesis 2:24 — "a man will leave his father and his mother, and will join with his wife" (WEB)
- MacDonald, *Unspoken Sermons* — on the maker of fatherhood, the Father of all the fathers, under whom every earthly father gives and receives
<!-- verified: "maker of fatherhood, the Father of all the fathers" in corpus/staging_v4_clean/ia/unspoken-sermons-first-third-series__unspokensermonsf0000macd.txt -->

### G63 — grandparent raising grandchildren
**Journal:** "I'm 67, retired two years, and I'm back to permission slips and math homework at the kitchen table because my daughter can't right now. Some nights my knees hurt so bad I sit on the tub edge to run their bath. I didn't plan this chapter. Most days I wouldn't trade it either."
**Expected echoes:**
- Psalm 71:18 — "even when I am old and gray-headed, God, don't forsake me, until I have declared your strength to the next generation" (WEB)
- Isaiah 46:4 — "even to old age I am he, and even to gray hairs I will carry you" (WEB)
- Kempis, *Imitation of Christ* — man proposeth, but God disposeth; the way of a man is not in himself
<!-- verified: "man proposeth, but God disposeth" in corpus/staging_v4_clean/rescue/kempis-imitation-of-christ.txt -->

### G64 — infertility, male factor, a husband's shame
**Journal:** "Got my results Tuesday. It's me. The doctor was kind about it, used words like 'parameters,' and my wife held my hand in the parking lot and said all the right things. I keep thinking about every joke I ever made about being a dad someday and I want to go back and shut that guy up."
**Expected echoes:**
- Psalm 25:2-3 — "Don't let me be shamed. Don't let my enemies triumph over me. Yes, no one who waits for you shall be shamed" (WEB)
- Isaiah 54:4 — "Don't be afraid, for you will not be ashamed" (WEB)
- Bunyan, *Grace Abounding* — Bunyan's own years of shame and a tormented conscience, written by the chief of sinners for the chief of sinners
<!-- verified: "chief of sinners" in corpus/staging_v4_clean/ia/grace-abounding-to-the-chief-of-sinners__bwb-t3-cbt-732.txt -->
**Hard negative:** Genesis 1:28 ("be fruitful, multiply, fill the earth" — same topic, but lands on this man as a command he is failing and a verdict on his body; the entry needs shame lifted, not fruitfulness commanded)

### G65 — adoption match that fell through
**Journal:** "The nursery has been painted since October. Today the agency called — the birth mother changed her mind, which is her right, I know it's her right, I have always said it's her right. I closed the nursery door on my way past and I don't know when I'll open it again."
**Expected echoes:**
- Lamentations 3:21-24 — "This I recall to my mind; therefore I have hope... great is your faithfulness" (WEB)
- Psalm 27:13-14 — "I am still confident of this: I will see the goodness of Yahweh in the land of the living. Wait for Yahweh" (WEB)
- Julian of Norwich, *Revelations* — "all shall be well, and all shall be well, and all manner of thing shall be well"
<!-- verified: "all shall be well" in corpus/staging_v4_clean/ccel/julian-revelations.txt -->

### G66 — pregnancy after loss, afraid to hope
**Journal:** "Twelve weeks. The ultrasound tech said 'there's the heartbeat' and I started crying before I could stop myself, happy and terrified in the same breath. I haven't bought a single thing. It feels like buying anything would be tempting fate, which I know is not how God works, but here we are."
**Expected echoes:**
- Psalm 56:8 — "You number my wanderings. You put my tears into your bottle" (WEB)
- Luke 1:78-79 — "the dawn from on high has visited us, to shine on those who sit in darkness and the shadow of death" (WEB)
- Herbert, *The Temple* — "The Flower": after winter and grief, "and now in age I bud again" — life returning in the one who thought the season was over
<!-- verified: "And now in age I bud again" in corpus/staging_v4_clean/ia/herbert-the-temple.txt -->

### G67 — adult caring for a special-needs brother
**Journal:** "Mom's gone two years now so Tuesdays are mine — I take my brother to get his haircut and to the diner where they know his order. He's 44 and I'm 49 and some lady at the diner told me I'm a saint and I wanted to say he's not a project, he's my brother. We laughed the whole way home about nothing."
**Expected echoes:**
- 1 Corinthians 12:22-24 — "the parts of the body which seem to be weaker are necessary... God has composed the body, giving more abundant honor to the part which lacked" (WEB)
- John 9:2-3 — "neither did this man sin, nor his parents; but that the works of God might be revealed in him" (WEB)
- Donne, *Devotions* — no man is an island, entire of itself; every man is a piece of the continent
<!-- verified: "island, entire of itself" in corpus/staging_v4_clean/ia/devotions-by-j-donne-with-two-sermons__devotionsbyjdon00donngoog.txt -->

### G68 — caring for a child with chronic illness
**Journal:** "We have a hospital bag that just lives by the door now. Flare-ups, labs, the children's hospital two hours away, sleeping in the chair that folds out into something that is technically a bed. She's brave in a way that makes the nurses cry. I do my crying in the parking garage, on schedule, level three."
**Expected echoes:**
- Psalm 41:3 — "Yahweh will sustain him on his sickbed, and restore him from his bed of sickness" (WEB)
- 2 Corinthians 12:9 — "My grace is sufficient for you, for my power is made perfect in weakness" (WEB)
- Donne, *Devotions* — written from his own sickbed, on the church bell that tolls and the suddenness of affliction: any man's death diminishes me
<!-- verified: "bell tolls" in corpus/staging_v4_clean/ia/devotions-by-j-donne-with-two-sermons__devotionsbyjdon00donngoog.txt -->

### G69 — marriage after kids, roommates feeling
**Journal:** "We run a great household. Groceries, bills, the calendar on the fridge is a work of art. But last night we sat on opposite ends of the couch on our phones and I couldn't remember the last time we talked about anything that wasn't logistics. I miss us and I don't even know where us went."
**Expected echoes:**
- Revelation 2:4-5 — "you have left your first love. Remember therefore from where you have fallen, and repent, and do the first works" (WEB)
- Song of Solomon 2:15 — "Catch for us the foxes, the little foxes that spoil the vineyards" (WEB)
- John of the Cross, *Dark Night* — on the weariness of spirit and aridity that comes in a season when love is present but unfelt
<!-- verified: "weariness of spirit and aridity" in corpus/staging_v4_clean/rescue/john-of-the-cross-dark-night.txt -->

### G70 — a date night that went badly
**Journal:** "First real date in five months. Sitter, reservations, the good shirt. Somewhere between the appetizer and the check we ended up re-litigating an argument from October and drove home in total silence. We were supposed to be fixing the distance, not adding a new exhibit."
**Expected echoes:**
- Proverbs 15:1 — "A gentle answer turns away wrath, but a harsh word stirs up anger" (WEB)
- James 1:19-20 — "let every man be swift to hear, slow to speak, and slow to anger" (WEB)
- Fénelon, *Spiritual Letters* — on the desires that wound our self-love, and the small deaths to pride that love requires
<!-- verified: "however it may wound our self-love" in corpus/staging_v4_clean/additions/fenelon-spiritual-letters.txt -->

### G71 — spouse working nights, ships passing
**Journal:** "She leaves for the hospital at 6:40 while I'm putting dinner on the table. I wake up to her keys in the door at 7 in the morning and she's asleep by the time I'm home for lunch. We leave notes on the fridge like roommates in a dorm. I miss my wife in my own house."
**Expected echoes:**
- Song of Solomon 3:1 — "By night on my bed, I sought him whom my soul loves. I sought him, but I didn't find him" (WEB)
- Psalm 63:6-7 — "when I remember you on my bed, and think about you in the night watches" (WEB)
- John of the Cross, *Spiritual Canticle* — the bride's cry for the hidden Beloved: "Where hast thou hidden thyself?"
<!-- verified: "Where hast thou hidden thyself" in corpus/staging_v4_clean/ia/a-spiritual-canticle-of-the-soul-and-the-bridegroom-christ__spiritualcanticl0000john.txt -->

### G72 — in-law boundary fight
**Journal:** "His mother let herself in with the spare key again while we were at church — 'just dropping off soup.' He says it's not worth a war, I say that's exactly how we got here. Now I'm the difficult one at Sunday dinner and he's quiet in the car both ways."
**Expected echoes:**
- Genesis 2:24 — "Therefore a man will leave his father and his mother, and will join with his wife, and they will be one flesh" (WEB)
- Ephesians 4:15 — "speaking truth in love, we may grow up in all things into him" (WEB)
- Bernard of Clairvaux, *On Loving God* — on the degrees of love, and how even good love curdles when a man loves himself for his own sake first
<!-- verified: "man loves himself for his own sake" in corpus/staging_v4_clean/ia/on-loving-god-by-st-bernard-of-clairvaux__on-loving-god-by-saint-bernard-of-clairvaux.txt -->

### G73 — family group-chat blowup
**Journal:** "Somebody sent a news article to the family chat and by dinner it was forty messages deep and my uncle was typing in all caps. My sister left the group. Mom called me crying asking me to fix it, like I'm the family's IT department for feelings. I typed and deleted about nine replies."
**Expected echoes:**
- James 3:5-6 — "the tongue is a small part, but it makes great boasts... the tongue is a fire" (WEB)
- Proverbs 17:14 — "The beginning of strife is like breaching a dam, therefore stop contention before quarreling breaks out" (WEB)
- Law, *A Serious Call to a Devout and Holy Life* — on governing speech in a quarrel: keep your tongue to yourself, and be grieved at your own part in it
<!-- verified: "and your tongue to yourself" in corpus/staging_v4_clean/ia/a-serious-call-to-a-devout-and-holy-life__aseriouscalltoa01lawgoog.txt -->

### G74 — aging parents moving in
**Journal:** "Cleared out the guest room this weekend and put Dad's recliner by the window where the light is good. Mom keeps apologizing for being a burden and I keep saying the word isn't burden, and mostly I mean it. The house is smaller and louder and stranger now, and also somehow more itself."
**Expected echoes:**
- Ruth 1:16 — "where you go, I will go; and where you stay, I will stay. Your people will be my people, and your God my God" (WEB)
- 1 Timothy 5:4 — "let them learn first to show godliness toward their own family, and to repay their parents" (WEB)
- Augustine, *Confessions* IX — Augustine and Monica at the window in Ostia, in the house they shared in her last season, talking together of the life to come
<!-- verified: "the garden of the house we occupied at Ostia" in corpus/staging_v4_clean/ccel/the-confessions-of-st-augustin__st-augustine-the-confessions-and-letters-of-st-augustine-with-a-sketch-of-his-life-and-work.txt -->

### G75 — dividing a parent's belongings after the funeral
**Journal:** "Three siblings, one kitchen table, and Mom's whole house to sort by Sunday. The fight, when it came, was over a chipped gravy boat nobody wanted until somebody else picked it up. I stood in her closet smelling her sweaters and thought: this is not what any of this stuff is."
**Expected echoes:**
- Luke 12:13-15 — "Teacher, tell my brother to divide the inheritance with me... Beware! Keep yourselves from covetousness, for a man's life doesn't consist of the abundance of the things which he possesses" (WEB)
- Ecclesiastes 7:2-4 — "it is better to go to the house of mourning than to the house of feasting" (WEB)
- Kempis, *Imitation of Christ* — all is vanity, save to love God and Him only to serve; contempt of the world's goods at the graveside
<!-- verified: "all is vanity, save to love God" in corpus/staging_v4_clean/rescue/kempis-imitation-of-christ.txt -->
**Hard negative:** 1 Timothy 6:10 ("the love of money is a root of all kinds of evil" — same topic on its face, but it accuses grieving siblings of greed when the fight is really about grief with nowhere to go; the entry needs the inheritance warning spoken to the heart, not a charge of money-love)

### G76 — laid off at 55, applications going nowhere
**Journal:** "Forty-one applications since March. Most don't even send the rejection anymore, just silence. I'm 55 and starting to wonder if the working part of my life ended and nobody told me. My wife says we'll be fine and I nod like I believe it."
**Expected echoes:**
- Isaiah 46:4 — "even to old age I am he, and even to gray hairs I will carry you" (WEB)
- Psalm 71:17-18 — "even to old age and gray hairs, O God, do not forsake me" (WEB)
- Kempis, *Imitation of Christ* XII — on the uses of adversity: in the time of adversity there is hope of great progress
<!-- verified: "in the time of adversity, then is there hope of great progress" in corpus/staging_v4_clean/rescue/kempis-imitation-of-christ.txt -->

### G77 — small business failing slowly
**Journal:** "The shop's been bleeding for a year. Not dying fast, just a little worse every month — one less catering order, one more repair I can't afford. I do the books at the kitchen table at midnight and try not to do them in my head at church."
**Expected echoes:**
- Habakkuk 3:17-18 — "though the fig tree doesn't flourish... yet I will rejoice in the LORD" (WEB)
- Psalm 90:17 — "establish the work of our hands for us" (WEB)
- Brother Lawrence, *Practice of the Presence* — the time of business does not differ from the time of prayer; God present in the work itself, not only after it succeeds
<!-- verified: "does not with me differ from the time of prayer" in corpus/staging_v4_clean/rescue/brother-lawrence-practice.txt -->

### G78 — family business at the mercy of weather
**Journal:** "Third generation on this farm and it still comes down to rain. Too much in April, none in July. Dad watches the sky like it's a person who owes him money. I don't know how to pray about weather without feeling like I'm asking God to pick favorites."
**Expected echoes:**
- James 5:7 — "the farmer waits for the precious fruit of the earth, being patient over it, until it receives the early and late rain" (WEB)
- Psalm 65:9-10 — "you visit the earth and water it... you prepare their grain" (WEB)
- de Caussade, *Abandonment to Divine Providence* — the sacrament of the present moment: each season and circumstance received from God's hand as it comes
<!-- verified: "Sacrament of the present moment" in corpus/staging_v4_clean/gutenberg/abandonment-to-divine-providence.txt -->

### G79 — nurse after a patient died on shift
**Journal:** "We lost him at 4 a.m. I did compressions until my arms shook, and then I went and charted it like it was a grocery list, and then I cried in the supply room for exactly three minutes because the next bed was already calling. His wife was holding his shoes."
**Expected echoes:**
- 2 Corinthians 1:3-4 — "the God of all comfort, who comforts us in all our affliction" (WEB)
- John 11:35 — "Jesus wept" (WEB)
- Donne, *Devotions* XVII — the bell that tolls for another tolls for thee; every death diminishes the whole body
<!-- verified: "for whom this bell tolls" in corpus/staging_v4_clean/ia/devotions-by-j-donne-with-two-sermons__devotionsbyjdon00donngoog.txt -->

### G80 — teacher who dreads September
**Journal:** "It's August and the back-to-school dreams have started — the classroom I can't control, the roster with forty names. I used to love this job. Now I sit in the parking lot on the last day of summer break and have to talk myself into walking in."
**Expected echoes:**
- Galatians 6:9 — "let us not be weary in doing well, for in due season we will reap, if we don't give up" (WEB)
- Isaiah 40:31 — "those who wait for the LORD will renew their strength" (WEB)
- Cassian, *Conferences* — on accidie, the weariness of heart that makes a man hate his cell and his work and long to be anywhere else
<!-- verified: "weariness of heart" in corpus/staging_v4_clean/ccel/the-conferences-of-john-cassian__npnf2-11-sulpitius-severus-vincent-of-lerins-john-cassian.txt -->

### G81 — first responder after a bad call
**Journal:** "Bad wreck on the interstate last night. I won't write what I saw. I came home, showered twice, and sat in the driveway for twenty minutes before I could go in and be normal for my kids. The guys at the station joke about it. I laugh too. Then I drive home."
**Expected echoes:**
- Psalm 46:1 — "God is our refuge and strength, a very present help in trouble" (WEB)
- Isaiah 43:2 — "when you pass through the waters, I will be with you" (WEB)
- John of the Cross, *Dark Night* — the night that is more lovely than the dawn: God present and working in the darkness the soul cannot feel
<!-- verified: "night more lovely than the dawn" in corpus/staging_v4_clean/rescue/john-of-the-cross-dark-night.txt -->

### G82 — passed over for promotion, bitterness
**Journal:** "They gave it to Marcus. Marcus, who I trained. I smiled in the meeting and shook his hand and I have been composing bitter little speeches in the shower ever since. I don't even know if I wanted the job that much. I just know I hate what losing it is doing to me."
**Expected echoes:**
- Psalm 73:2-3 — "my feet were almost gone... I was envious of the arrogant, when I saw the prosperity of the wicked" (WEB)
- James 3:14-16 — "if you have bitter jealousy and selfish ambition in your heart... there is confusion and every evil deed" (WEB)
- Kempis, *Imitation of Christ* I — learn to love to be unknown and counted for nothing
<!-- verified: "love to be thyself unknown and to be counted for nothing" in corpus/staging_v4_clean/rescue/kempis-imitation-of-christ.txt -->

### G83 — crossed an ethical line at work once, it stays with you
**Journal:** "Six years ago I signed off on numbers I knew weren't right. Nobody caught it, nobody got hurt, I got a bonus. I have confessed it in prayer a hundred times and it still shows up at 2 a.m. like it happened last week. I don't know what else to do with it."
**Expected echoes:**
- Psalm 51:3 — "for I know my transgressions, and my sin is constantly before me" (WEB)
- 2 Samuel 12:7 — "You are the man" — Nathan confronting David with the sin he had lived beside comfortably (WEB)
- Augustine, *Confessions* II — the pear theft: a sin committed for its own sake, dissected years later because it would not stop accusing him
<!-- verified: "Theft is punished by Thy law, O Lord" in corpus/staging_v4_clean/ccel/the-confessions-of-st-augustin__st-augustine-the-confessions-and-letters-of-st-augustine-with-a-sketch-of-his-life-and-work.txt -->

### G84 — imposter syndrome in a new role
**Journal:** "Week three of the new job and I am one meeting away from everyone figuring out I have no idea what I'm doing. I rehearse sentences in the hallway before I say them out loud. Someone is going to ask a basic question I can't answer and that will be that."
**Expected echoes:**
- Exodus 3:11-12 — "Who am I, that I should go...? I will be with you" (WEB)
- 2 Corinthians 12:9 — "my grace is sufficient for you, for my power is made perfect in weakness" (WEB)
- Luther, *Commentary on Galatians* — a man is not justified by the works of the law: a person's standing does not rest on performing competence
<!-- verified: "a man is not justified by the works of the law" in corpus/staging_v4_clean/ccel/luther-galatians.txt -->

### G85 — workaholism, chose the office again
**Journal:** "Told my daughter I'd be home for her recital and then a client called and I stayed. Again. She didn't even cry this time, which is worse. Work is the one place I always know what to do and home keeps asking me questions I can't spreadsheet."
**Expected echoes:**
- Ecclesiastes 4:6 — "better is a handful, with quietness, than two handfuls with labor and chasing after wind" (WEB)
- Mark 8:36 — "for what does it profit a man to gain the whole world and forfeit his life?" (WEB)
- Eckhart, *Selected Sermons* (Field 1909) — the sermon on Martha and Mary: "One thing is necessary" set against anxious, multiplying work
<!-- verified: "said our Lord to Martha" in corpus/staging_v4_clean/ccel/eckhart-selected-sermons.txt -->

### G86 — spouse retired, you're still working
**Journal:** "Tom retired in June and he's got tomatoes and Tuesdays at the lake and a whole new slow life. I get up at 5:30 and commute and come home to his peace like a tourist. We're happy. It's just strange being in different seasons under the same roof."
**Expected echoes:**
- Ecclesiastes 3:1 — "for everything there is a season, and a time for every purpose under heaven" (WEB)
- Psalm 90:12 — "teach us to count our days, that we may gain a heart of wisdom" (WEB)
- Traherne, *Centuries of Meditations* — you never enjoy the world aright until you learn to see it again with wonder, as if new
<!-- verified: "You never enjoy the world aright till the sea" in corpus/staging_v4_clean/ia/centuries-of-meditations__centuriesmedita00trahgoog.txt -->

### G87 — debt, hiding statements from your spouse
**Journal:** "The credit card statements go to my email and I delete the notifications before she sees them. It's not even the amount anymore, it's that I've built this whole second set of books in our marriage. Every month I swear I'll tell her after the next paycheck."
**Expected echoes:**
- Ephesians 4:25 — "putting away falsehood, speak truth each one with his neighbor" (WEB)
- Proverbs 28:13 — "he who conceals his sins doesn't prosper, but whoever confesses and renounces them finds mercy" (WEB)
- Kempis, *Imitation of Christ* — a good conscience and a holy life are better than hidden learning and hidden accounts; peace comes from living in the open
<!-- verified: "a good conscience and a holy life is better" in corpus/staging_v4_clean/rescue/kempis-imitation-of-christ.txt -->
**Hard negative:** Romans 13:8 ("owe no one anything, except to love one another" — a proof-text about debt itself; this entry's wound is the hiding and the broken trust, not a borrowing rule)

### G88 — gambling losses creeping
**Journal:** "It started as twenty bucks on games with the guys. Now I'm checking lines at red lights and there's a second app she doesn't know about. I'm not down that much. That's what I keep saying. I'm down enough that I did the math at 1 a.m. and then deleted the note."
**Expected echoes:**
- 1 Timothy 6:9-10 — "those who are determined to be rich fall into a temptation and a snare... the love of money is a root of all kinds of evil" (WEB)
- Ecclesiastes 5:10 — "he who loves silver will not be satisfied with silver" (WEB)
- Augustine, *Confessions* VI — Alypius dragged to the games against his will, who opened his eyes at the roar and was drunken with the bloody pastime, and kept going back
<!-- verified: "drunken with the bloody pastime" in corpus/staging_v4_clean/ccel/the-confessions-of-st-augustin__st-augustine-the-confessions-and-letters-of-st-augustine-with-a-sketch-of-his-life-and-work.txt -->

### G89 — inheritance received, siblings watching
**Journal:** "Mom's estate settled and the check is bigger than I expected. My brother asked what I got, in that careful voice. Nobody's fighting. Yet. I can feel everyone doing quiet math about everyone else and I hate that money can rearrange a family this fast."
**Expected echoes:**
- Luke 12:13-15 — "Teacher, tell my brother to divide the inheritance with me... watch out and guard yourselves against covetousness" (WEB)
- 1 Timothy 6:6-8 — "godliness with contentment is great gain... having food and clothing, we will be content with that" (WEB)
- Kempis, *Imitation of Christ* — boast not in riches if you have them; riches held loosely or they hold you
<!-- verified: "Boast not thyself in thy riches if thou hast them" in corpus/staging_v4_clean/rescue/kempis-imitation-of-christ.txt -->

### G90 — inheritance fight with siblings
**Journal:** "The lake house. Three of us, one house, and a group text that gets colder every week. My sister has a lawyer now. Dad hasn't been gone four months and we're already the family he used to shake his head about at other people's funerals."
**Expected echoes:**
- Genesis 13:8-9 — "let there be no strife between me and you... for we are relatives" — Abram giving Lot first choice of the land (WEB)
- James 4:1 — "where do wars and fightings among you come from? Don't they come from your pleasures that war in your members?" (WEB)
- Law, *A Serious Call to a Devout and Holy Life* — his one rule of charity: spend all you can for the good of others, a rule that turns an estate from a prize to grasp into a trust to give
<!-- verified: "but one rule for charity, and that will be, to spend all" in corpus/staging_v4_clean/ia/a-serious-call-to-a-devout-and-holy-life__aseriouscalltoa01lawgoog.txt -->
**Hard negative:** Genesis 27 (Jacob taking Esau's blessing by deceit — same family-inheritance grab, but the entry is about refusing to become that story, not a blessing stolen)

### G91 — house fire, lost everything material
**Journal:** "The fire took the house Tuesday night. We're fine, the dog's fine, and I keep saying that like a script. But my grandmother's quilt, the kids' drawings on the fridge, twenty years of photographs — gone is a bigger word than I understood last week."
**Expected echoes:**
- Isaiah 43:2 — "when you walk through the fire, you will not be burned, and flame will not scorch you" (WEB)
- Lamentations 3:22-24 — "it is because of the LORD's loving kindnesses that we are not consumed... great is your faithfulness" (WEB)
- Julian of Norwich, *Revelations* — all shall be well, and all shall be well, and all manner of thing shall be well
<!-- verified: "all shall be well, and all shall be well, and all manner of" in corpus/staging_v4_clean/ccel/julian-revelations.txt -->

### G92 — hurricane evacuation, coming back to damage
**Journal:** "We evacuated with the cat and a laundry basket of documents and came back to four feet of water in the house and the whole street gutting drywall into piles on the curb. Nobody on this block is okay and somehow that's the only comforting part. Nobody's doing this alone."
**Expected echoes:**
- Psalm 46:1-3 — "God is our refuge and strength... though the waters roar and be troubled" (WEB)
- Nahum 1:7 — "the LORD is good, a stronghold in the day of trouble; and he knows those who take refuge in him" (WEB)
- Donne, *Devotions* XVII — no man is an island: every man is a piece of the continent, and a neighbor's loss diminishes and binds the whole street
<!-- verified: "every man is a piece of the continent, a part of the main" in corpus/staging_v4_clean/ia/devotions-by-j-donne-with-two-sermons__devotionsbyjdon00donngoog.txt -->
**Hard negative:** Psalm 91:10 ("no evil will befall you, neither will any plague come near your dwelling" — after the house has actually flooded it reads as a broken guarantee; the entry needs refuge amid the damage, not a promise that failed)

### G93 — insurance denial after the storm, bureaucracy despair
**Journal:** "Claim denied. Wrong category of water, apparently. I've spent eleven hours on hold this month with people reading scripts at me and I cried at a form today. A form. I don't even know what I'm asking God for anymore, just that somebody, somewhere, sees this."
**Expected echoes:**
- Luke 18:1-8 — the persistent widow and the unjust judge: "will not God bring about justice for his chosen ones who cry to him day and night?" (WEB)
- Psalm 10:17-18 — "you will cause your ear to hear, to judge the fatherless and the oppressed" (WEB)
- Bunyan, *Pilgrim's Progress* — Christian and Hopeful locked in Doubting Castle, whose owner was Giant Despair, and freed at last by the key called Promise
<!-- verified: "Doubting Castle, the owner whereof was Giant Despair" in corpus/staging_v4_clean/ccel/bunyan-pilgrims-progress.txt -->

### G94 — promoted, now your friends' boss
**Journal:** "As of Monday I supervise four people I used to eat lunch with. I have to write up Dana next week for the same lateness I used to cover for her. Nobody warns you the promotion comes with losing your friends at exactly the speed of your first hard decision."
**Expected echoes:**
- Luke 22:25-27 — "the one who is chief, as the one who serves" (WEB)
- 1 Peter 5:2-3 — "shepherd the flock of God... not as lording it over those entrusted to you, but making yourselves examples" (WEB)
- Chrysostom, *On the Priesthood* — the soul of the one set over others should be purer than sunbeams: the fearful weight of having charge of people you know
<!-- verified: "The soul of the priest should be purer than" in corpus/staging_v4_clean/ia/on-the-priesthood-in-six-books__onpriesthood00unkngoog.txt -->

### G95 — remote-work isolation
**Journal:** "Fourteen months working from my spare room. My coworkers are initials in a chat window. Some days the only voice I hear out loud is my own on calls, and last week I went three days without leaving the apartment and barely noticed. That's the part that scares me."
**Expected echoes:**
- Ecclesiastes 4:9-10 — "two are better than one... woe to him who is alone when he falls, and has no one to lift him up" (WEB)
- Hebrews 10:24-25 — "not forsaking our own assembling together, as the custom of some is" (WEB)
- Augustine, *Confessions* IV — on his friend: "Thou half of my soul" — friendship as the soul's other half, and what its absence costs
<!-- verified: "Thou half of my soul" in corpus/staging_v4_clean/ccel/the-confessions-of-st-augustin__st-augustine-the-confessions-and-letters-of-st-augustine-with-a-sketch-of-his-life-and-work.txt -->

### G96 — congregation shrinking, wondering if it's you
**Journal:** "Counted heads during the second hymn. Twenty-three. We were sixty before the pandemic and the new subdivision church has a coffee bar. I drive home every Sunday running the same audit: is this town changing, or is it me? I can't tell anymore and both answers hurt."
**Expected echoes:**
- 1 Corinthians 3:6-7 — "I planted, Apollos watered, but God made it grow... neither he who plants nor he who waters is anything, but God who makes it grow" (WEB)
- Isaiah 49:4 — "I have labored in vain, I have spent my strength for nothing... yet my judgment is with the LORD" (WEB)
- Baxter, *The Reformed Pastor* — take heed to yourselves first: the minister's own soul examined before the flock's numbers are read as his verdict
<!-- verified: "Take heed to yourselves, lest your example" in corpus/staging_v4_clean/ia/the-reformed-pastor-a-discourse-on-the-pastoral-office__reformedpastor00baxtgoog.txt -->

### G97 — having to fire a staff member
**Journal:** "I have to let Andre go on Friday. He's a good man having a bad year and the work is genuinely suffering, and both of those are true at once. I've rehearsed the conversation in the car all week. I keep hoping for a version where doing the right thing doesn't feel this awful."
**Expected echoes:**
- Micah 6:8 — "to act justly, to love mercy, and to walk humbly with your God" (WEB)
- 2 Timothy 2:24-25 — "the Lord's servant must not quarrel, but be gentle toward all... correcting those who oppose him with gentleness" (WEB)
- Kempis, *Imitation of Christ* I.14 — on avoiding rash judgment: judge another's case as you would have your own judged, and carry hard duties without contempt
<!-- verified: "rash judgment" in corpus/staging_v4_clean/rescue/kempis-imitation-of-christ.txt -->

### G98 — teaching Sunday school feeling like a fraud
**Journal:** "Sunday I taught eight-year-olds about trusting God with a straight face, six days after I lay awake until 3 a.m. convinced everything was falling apart. One of the kids asked if I ever get scared and I said 'sometimes' and felt like the whole lesson was hanging on that word."
**Expected echoes:**
- John 21:15-17 — "feed my lambs... tend my sheep" — the denier restored and handed people to teach anyway (WEB)
- 2 Corinthians 4:7 — "we have this treasure in clay vessels, that the exceeding greatness of the power may be of God, and not from ourselves" (WEB)
- Bunyan, *Grace Abounding* — he preached what he felt, what he smartingly did feel: an unlearned tinker teaching from experienced grace rather than credentials
<!-- verified: "what I felt, what I smartingly did feel" in corpus/staging_v4_clean/ia/grace-abounding-to-the-chief-of-sinners__bwb-t3-cbt-732.txt -->

### G99 — craftsmanship, good work nobody sees
**Journal:** "Finished the dovetails on a cabinet that'll sit in a client's laundry room where nobody will ever look at the joints. Took the extra hour anyway. My old man used to say the back of the drawer is where you find out who made it. Nobody will find out. I did it anyway."
**Expected echoes:**
- Colossians 3:23-24 — "whatever you do, work heartily, as for the Lord and not for men" (WEB)
- Matthew 6:4 — "your Father who sees in secret will reward you" (WEB)
- Brother Lawrence, *Practice of the Presence* — in the noise and clutter of his kitchen, with several people calling for different things, he possessed God in as great tranquillity as at prayer
<!-- verified: "In the noise and clutter of my kitchen" in corpus/staging_v4_clean/rescue/brother-lawrence-practice.txt -->

### G100 — unemployment benefits running out
**Journal:** "Two more checks and the benefits end. The letter calls it 'exhaustion of entitlement,' which is a cold way to say the floor has a date on it. I'm still applying every day. I'm not lazy and I'm not fine, and I need those two things to be able to be true at the same time."
**Expected echoes:**
- 1 Kings 17:14-16 — the widow's jar of meal that did not run out through the famine: "the jar of meal didn't run out, neither did the jar of oil lack" (WEB)
- Philippians 4:19 — "my God will supply every need of yours according to his riches in glory" (WEB)
- MacDonald, *Unspoken Sermons* — on the Father who knoweth what we need: trust in a Father's knowledge of our need, against distrust dressed as realism
<!-- verified: "your Father knoweth" in corpus/staging_v4_clean/ia/unspoken-sermons-first-third-series__unspokensermonsf0000macd.txt -->
**Hard negative:** 2 Thessalonians 3:10 ("if any will not work, neither let him eat" — aimed at willful idleness; this entry is a willing worker whose benefits clock ran out, and the verse lands as an accusation he has already made against himself)

### G101 — depression with a diagnosis and an unfilled prescription
**Journal:** "The psychiatrist said the word out loud — depression — and part of me was relieved it has a name. The prescription is printed and folded in my wallet and has been for nine days. I keep meaning to fill it and I keep driving past the pharmacy, and I don't even know what I'm waiting for."
**Expected echoes:**
- Psalm 42:5 — "Why are you in despair, my soul? Why are you disturbed within me? Hope in God" (WEB)
- Psalm 88:18 — "You have put lover and friend far from me, and my acquaintances into darkness" (WEB)
- John of the Cross, *Dark Night* — the night of sense, when the soul finds no comfort in the things of God or in anything else, and the flatness itself is named and mapped
<!-- verified: "no comfort in the things of God" in corpus/staging_v4_clean/rescue/john-of-the-cross-dark-night.txt -->

### G102 — panic attack in the grocery store
**Journal:** "Halfway down the cereal aisle my heart started slamming and the lights went too bright and I left a full cart sitting there and sat in my car gripping the wheel until my hands stopped shaking. Nothing was wrong. That's the worst part — nothing was wrong and my body didn't believe me."
**Expected echoes:**
- Psalm 56:3 — "When I am afraid, I will put my trust in you" (WEB)
- Isaiah 41:10 — "Don't you be afraid, for I am with you. Don't be dismayed, for I am your God" (WEB)
- Augustine, *Confessions* I — the restless heart that finds no rest until it rests in God; a body and soul in alarm with nothing to attach the alarm to
<!-- verified: "our hearts are restless till they find rest in Thee" in corpus/staging_v4_clean/ccel/the-confessions-of-st-augustin__st-augustine-the-confessions-and-letters-of-st-augustine-with-a-sketch-of-his-life-and-work.txt -->

### G103 — spouse with bipolar, scared of the up weeks too
**Journal:** "Everyone thinks the down weeks are the hard part. But it's the up that scares me now — three hours of sleep, the credit card, the business idea at 2 a.m. that I'm a coward for not funding. I love her in every version and I am tired of bracing in all of them."
**Expected echoes:**
- Galatians 6:2 — "Bear one another's burdens, and so fulfill the law of Christ" (WEB)
- Ecclesiastes 4:9-10 — "Two are better than one... if they fall, the one will lift up his fellow" (WEB)
- Kempis, *Imitation of Christ* I.16 — bearing with the faults and frailties of others patiently, the long daily work of staying gentle with someone you cannot fix
<!-- verified: "bearing with the faults of others" in corpus/staging_v4_clean/rescue/kempis-imitation-of-christ.txt -->

### G104 — intrusive thoughts as a new mom, ashamed
**Journal:** "The baby was screaming at 4 a.m. and a thought crossed my mind so ugly I put her down in the crib and stood in the bathroom shaking. I would never. I love her more than my own life. What kind of mother has a brain that even goes there?"
**Expected echoes:**
- Psalm 139:23-24 — "Search me, God, and know my heart. Try me, and know my thoughts" (WEB)
- Bunyan, *Grace Abounding* — his torment by blasphemous thoughts that stirred up questions against the very being of God; the thoughts came unbidden and he took them as proof he was lost
<!-- verified: "blasphemous thoughts were such as stirred up questions in me" in corpus/staging_v4_clean/ia/grace-abounding-to-the-chief-of-sinners__bwb-t3-cbt-732.txt -->
- Desert Fathers, *Paradise* (Budge) — Macarius makes the brother reveal his thoughts out loud to an elder and gives him encouragement; the hidden thought loses its power when it is spoken
<!-- verified: "made the brother reveal his thoughts" in corpus/staging_v4_clean/additions/desert-fathers-paradise-budge.txt -->
**Hard negative:** Matthew 12:31 (blasphemy against the Spirit as the unforgivable sin — it is the exact verse her fear seizes on; it condemns where this entry needs the distinction between a thought suffered and a sin chosen)

### G105 — watching a parent decline with Parkinson's
**Journal:** "Dad's hands shook so bad at lunch he finally just put the fork down and waited for me to notice without him asking. This is a man who rebuilt a transmission on our kitchen table. Every visit something smaller is gone and he knows it and we both pretend the noticing is one-sided."
**Expected echoes:**
- Isaiah 46:4 — "Even to old age I am he, and even to gray hairs I will carry you" (WEB)
- Psalm 71:9 — "Don't reject me in my old age. Don't forsake me when my strength fails" (WEB)
- John Donne, *Devotions upon Emergent Occasions* — meditations written through his own sickness and decline, on the man who may be so ill he does not know the bell tolls for him
<!-- verified: "he for whom this bell tolls may be so ill" in corpus/staging_v4_clean/ia/devotions-by-j-donne-with-two-sermons__devotionsbyjdon00donngoog.txt -->

### G106 — stroke recovery, words won't come
**Journal:** "I know exactly what I want to say. It's right there, fully formed, and then my mouth hands me the wrong word or just nothing, and I watch my family's faces do the patient thing. I was the one who gave the toasts. Now I point at the refrigerator like a toddler."
**Expected echoes:**
- Romans 8:26 — "the Spirit himself makes intercession for us with groanings which can't be uttered" (WEB)
- Exodus 4:11-12 — "Who made man's mouth?... Now go, and I will be with your mouth" (WEB)
- Julian of Norwich, *Revelations* — her account of bodily sickness so severe she received the last rites and could not speak or move, and was met by God inside the helplessness
<!-- verified: "bodily sickness in youth, at thirty years of age" in corpus/staging_v4_clean/ccel/julian-revelations.txt -->

### G107 — cancer remission and survivor's guilt
**Journal:** "Scan was clear. Two years clear. I should be dancing and instead I sat in the parking garage thinking about Diane from my support group, whose wasn't, and who has three kids younger than mine. Why did the coin land my way? I feel ungrateful for even asking and I can't stop asking."
**Expected echoes:**
- Psalm 118:17 — "I will not die, but live, and declare the LORD's works" (WEB)
- Romans 14:8 — "For if we live, we live to the Lord. Or if we die, we die to the Lord" (WEB)
- John Donne, *Devotions upon Emergent Occasions* — written from a sickbed in a season when others around him were dying; no man is a separate island, and another's death diminishes the survivor
<!-- verified: "my physicians" in corpus/staging_v4_clean/ia/devotions-by-j-donne-with-two-sermons__devotionsbyjdon00donngoog.txt -->

### G108 — cancer recurrence, less fight the second time
**Journal:** "It's back. Everyone keeps telling me I'm a fighter and I want to say: I already fought. I did the fighting, I have the port scars and the bald photos to prove it. I don't know where a second war is supposed to come from. I'm not giving up, I'm just empty in a way I wasn't the first time."
**Expected echoes:**
- 2 Corinthians 12:8-9 — "My grace is sufficient for you, for my power is made perfect in weakness" (WEB)
- Herbert, *The Temple* ("Affliction") — affliction returns again and again until the poet, worn down by repeated sickness, nearly resigns the service altogether — and is held anyway
<!-- verified: "I thought the service brave" in corpus/staging_v4_clean/ia/herbert-the-temple.txt -->
- Julian of Norwich, *Revelations* — "I would be one of them and suffer with Him"; God met inside a sickness she had asked to understand from within
<!-- verified: "I would be one of them and suffer with Him" in corpus/staging_v4_clean/ccel/julian-revelations.txt -->

### G109 — aging hands that can't open jars
**Journal:** "Stood in my own kitchen defeated by a pickle jar. Me. I framed houses for thirty years, I could tear a deck off with a pry bar and these hands. My grandson opened it without looking up from his phone and something in me just sat down on the floor inside."
**Expected echoes:**
- Ecclesiastes 12:3 — "the keepers of the house shall tremble, and the strong men shall bow themselves" (WEB)
- Psalm 92:14 — "They will still produce fruit in old age. They will be full of sap and green" (WEB)
- Teresa of Avila, *Life* — watching a sister's patient endurance of sickness, Teresa prays God would give her a like patience for whatever sickness it might be His pleasure to send
<!-- verified: "give me a like patience" in corpus/staging_v4_clean/ia/the-life-of-saint-teresa-of-jesus-of-the-order-of-our-lady-of-carmel__the-life-of-saint-teresa-of-jesus-by-herself.txt -->

### G110 — body changed by mastectomy
**Journal:** "Caught my reflection getting out of the shower and just stood there dripping on the bathmat. It's been four months and my own body is still a surprise to me. My husband says I'm beautiful and I believe that he believes it. I'm not there yet and I don't know the road from here to there."
**Expected echoes:**
- 2 Corinthians 4:16 — "though our outward man is decaying, yet our inward man is renewed day by day" (WEB)
- Psalm 139:13-14 — "I am fearfully and wonderfully made. Your works are wonderful" (WEB)
- Julian of Norwich, *Revelations* — in her sickness she expected to have no manner of comfort of earthly life, and found God nearer in the ruined body, not despite it
<!-- verified: "no manner of comfort of earthly life" in corpus/staging_v4_clean/ccel/julian-revelations.txt -->

### G111 — using food to not feel
**Journal:** "Bad day at work, drive-thru on the way home. Fight with my sister, the pantry at 11 p.m. It's not hunger, it has never once been hunger — it's that chewing is quieter than thinking. I've eaten my way through every feeling for six years and the feelings are all still there, plus forty pounds of evidence."
**Expected echoes:**
- John 6:35 — "I am the bread of life. He who comes to me will not be hungry" (WEB)
- Cassian, *Conferences* — the first struggle is against the spirit of gluttony, the pleasures of the palate; the appetite must be named honestly before any other victory is possible
<!-- verified: "FIRST STRUGGLE MUST BE AGAINST THE SPIRIT OF GLUTTONY" in corpus/staging_v4_clean/ccel/the-conferences-of-john-cassian__npnf2-11-sulpitius-severus-vincent-of-lerins-john-cassian.txt -->
- William Law, *A Serious Call* — a life given to appetite and intemperance is no more Christian for being respectable; eating, like everything, falls under the rule of devotion
<!-- verified: "gluttony and intemperance" in corpus/staging_v4_clean/ia/a-serious-call-to-a-devout-and-holy-life__aseriouscalltoa01lawgoog.txt -->

### G112 — years-long insomnia, 3 a.m. club veteran
**Journal:** "Year six of this. I don't toss and turn anymore, I just report for duty — ceiling, clock, the fridge humming, my whole life reviewed by 4 a.m. Everyone's advice assumes it's a problem to solve. At this point it's just the country I live in, and it's lonely and dark and long."
**Expected echoes:**
- Psalm 63:6 — "when I remember you on my bed, and think about you in the night watches" (WEB)
- Psalm 121:4 — "Behold, he who keeps Israel will neither slumber nor sleep" (WEB)
- John of the Cross, *Dark Night* — the night of sense, endured in aridity and desolation, where the long dark is not abandonment but a passage God walks the soul through
<!-- verified: "the night of sense" in corpus/staging_v4_clean/rescue/john-of-the-cross-dark-night.txt -->

### G113 — your child's chronic pain, watching helpless
**Journal:** "She's nine and she plans her life around pain flares the way other kids plan around soccer. Tonight she asked me why God made her body wrong and I had nothing — I just held the heating pad and cried where she couldn't see. Fixing it is my whole job and I cannot fix it."
**Expected echoes:**
- Lamentations 2:19 — "pour out your heart like water before the face of the Lord. Lift up your hands toward him for the life of your young children" (WEB)
- Psalm 56:8 — "You put my tears into your bottle. Aren't they in your book?" (WEB)
- George MacDonald, *Unspoken Sermons* — the Father who bears our griefs and carries our sorrows in Christ, and does not watch a child's suffering from a distance
<!-- verified: "bearest our griefs and carriest our sorrows" in corpus/staging_v4_clean/ia/unspoken-sermons-first-third-series__unspokensermonsf0000macd.txt -->

### G114 — medical debt after the illness
**Journal:** "Beat the cancer, got the bill. Forty-one thousand dollars after insurance, in a payment plan that outlasts my oncologist's follow-up schedule. Every envelope with that hospital logo raises my heart rate like the diagnosis did. We did everything right. That's the part I can't get past."
**Expected echoes:**
- 2 Kings 4:1 — "the creditor has come to take my two children to be slaves" — the widow's debt after her husband's death, cried out to God as an emergency, not a disgrace (WEB)
- Philippians 4:19 — "My God will supply every need of yours according to his riches in glory in Christ Jesus" (WEB)
- William Law, *A Serious Call* — every employment of our talents, our time, or our money stands under God's will; money trouble is brought inside devotion, not left outside it
<!-- verified: "employment of our talents" in corpus/staging_v4_clean/ia/a-serious-call-to-a-devout-and-holy-life__aseriouscalltoa01lawgoog.txt -->

### G115 — waiting on your spouse's biopsy
**Journal:** "Results Friday. It's only Wednesday and we've already had the whole range — brave jokes at breakfast, crying in the laundry room, snapping about groceries like groceries matter. I'm the healthy one and I feel guilty for being terrified, like I'm borrowing fear that belongs to him."
**Expected echoes:**
- Isaiah 40:31 — "those who wait for the LORD will renew their strength" (WEB)
- Lamentations 3:25-26 — "It is good that a man should hope and quietly wait for the salvation of the LORD" (WEB)
- Fénelon, *Spiritual Letters* — the letter of consolation: "I think much of you and your sufferings; God will send his consolations into the depths of your soul"
<!-- verified: "God will send his consolations into the depths of your soul" in corpus/staging_v4_clean/additions/fenelon-spiritual-letters.txt -->

### G116 — relapse, day one again
**Journal:** "Eight months. Eight months gone in one weekend and I'm back at the meeting saying my name and 'day one' like a stranger. The shame isn't even the using — it's the faces. People who watched me get my chip. I almost didn't walk in. I almost just kept going."
**Expected echoes:**
- Micah 7:8 — "Don't rejoice against me, my enemy. When I fall, I will arise. When I sit in darkness, the LORD will be a light to me" (WEB)
- Chrysostom, *Exhortation to Theodore After His Fall* — written to a man who had fallen away: even if you despair of yourself ten thousand times, I will never despair of you; the fallen man who lifts his hands again lands the blow the enemy did not expect
<!-- verified: "I will never despair of thee" in corpus/staging_v4_clean/ccel/an-exhortation-to-theodore-after-his-fall__st-chrysostom-on-the-priesthood-ascetic-treatises-select-homilies-and-letters-homilies-on-the-statutes.txt -->
- Luke 15:20-24 — "he was lost, and is found... he was dead, and is alive again" — the father runs before the apology is finished (WEB)
**Hard negative:** Hebrews 6:4-6 (those who fall away "impossible to restore again to repentance" — lands on a day-one returner as a closed door; this entry needs the father running, not a warning about apostasy)

### G117 — hiding bottles, the double life
**Journal:** "Bottle behind the water heater, bottle in the garage toolbox, list in my head of which stores I've rotated through this week. At church I took communion Sunday and did the math on whether anyone could smell it. The hiding is its own full-time job and it's the part I hate most — worse than the drinking."
**Expected echoes:**
- Proverbs 28:13 — "He who conceals his sins doesn't prosper, but whoever confesses and renounces them finds mercy" (WEB)
- Augustine, *Confessions* — become deaf by the rattling of the chains of his mortality; habit forged link by link into a chain he could hear and could not break
<!-- verified: "I was become deaf by the rattling of the chains of my mortality" in corpus/staging_v4_clean/ccel/the-confessions-of-st-augustin__st-augustine-the-confessions-and-letters-of-st-augustine-with-a-sketch-of-his-life-and-work.txt -->
- James 5:16 — "Confess your offenses to one another, and pray for one another, that you may be healed" (WEB)

### G118 — pornography, the cycle and the shame
**Journal:** "Same loop for years: stress, loneliness, the phone in the bathroom, then the delete history, clear conscience theater, promise God this was the last time. I lead worship some Sundays. The gap between those two facts is where I live and it's eating me alive."
**Expected echoes:**
- Psalm 51:10 — "Create in me a clean heart, O God. Renew a right spirit within me" (WEB)
- Cassian, *Conferences* — no one who has not first faced his desires can stamp out the spirit of fornication; the war is won at the level of the thoughts, before the act
<!-- verified: "the spirit of fornication" in corpus/staging_v4_clean/ccel/the-conferences-of-john-cassian__npnf2-11-sulpitius-severus-vincent-of-lerins-john-cassian.txt -->
- Augustine, *Confessions* VIII — the chaste dignity of Continence reaching out her hands to a man who had prayed for purity "but not yet"; the divided will at the point of decision
<!-- verified: "chaste dignity of Continence" in corpus/staging_v4_clean/ccel/the-confessions-of-st-augustin__st-augustine-the-confessions-and-letters-of-st-augustine-with-a-sketch-of-his-life-and-work.txt -->
**Hard negative:** 2 Samuel 11 (David and Bathsheba — topically exact: a man, a roof, a woman, a cover-up; but the chapter is the sin itself with no repentance in it, and this entry needs the road out, not the fall replayed)

### G119 — one year sober, quiet pride
**Journal:** "Picked up my one-year chip tonight and cried in the truck after like a kid. Nobody threw a parade and that's fine — the parade is that I made coffee this morning in a kitchen I'm not ashamed of, and my daughter texted me back. A whole year of ordinary days. I built that, with a lot of help, one day at a time."
**Expected echoes:**
- Psalm 116:8 — "For you have delivered my soul from death, my eyes from tears, and my feet from falling" (WEB)
- Kempis, *Imitation of Christ* II.10 — of gratitude for the grace of God; thanksgiving, not self-congratulation, as the right posture over a rescued life
<!-- verified: "gratitude for the Grace of God" in corpus/staging_v4_clean/rescue/kempis-imitation-of-christ.txt -->
- Lamentations 3:22-23 — "they are new every morning. Great is your faithfulness" (WEB)

### G120 — a friend's suicide, questions that don't resolve
**Journal:** "Marcus. Thirty-one years of friendship and I keep doing the math on the last month — the text I answered late, the cookout I skipped. His mom asked me at the funeral if I thought God could forgive it and I said yes and I've been arguing with my own answer at 2 a.m. ever since. I don't need it tidy. I just need it held."
**Expected echoes:**
- Psalm 34:18 — "The LORD is near to those who have a broken heart, and saves those who have a crushed spirit" (WEB)
- Romans 8:38-39 — "neither death, nor life... will be able to separate us from the love of God" (WEB)
- Chesterton, *Orthodoxy* — the man who kills himself kills, symbolically, all men and wipes out the world; the act treated with full gravity, as a tearing of everything, not a statistic
<!-- verified: "The man who kills himself, kills all men" in corpus/staging_v4_clean/gutenberg/orthodoxy.txt -->

### G121 — looking back on your own suicidal season, grateful
**Journal:** "Found the notebook from that winter three years ago, the one with the lists of reasons that got shorter every page. I sat on the closet floor and read it like it was written by someone I used to know. I'm not him anymore. The dog needs feeding, my kid lost a tooth today, and I'm here for all of it. Thank God I'm here for all of it."
**Expected echoes:**
- Psalm 40:2-3 — "He brought me up also out of a horrible pit... He has put a new song in my mouth" (WEB)
- Bunyan, *Grace Abounding* — for two years together nothing would abide with him but damnation and the expectation of it — and the man who wrote that sentence was, by then, on the far side of it, telling the story
<!-- verified: "would abide with me but damnation" in corpus/staging_v4_clean/ia/grace-abounding-to-the-chief-of-sinners__bwb-t3-cbt-732.txt -->
- Psalm 30:5 — "weeping may stay for the night, but joy comes in the morning" (WEB)
**Hard negative:** Matthew 27:5 (Judas went out and hanged himself — topically the nearest suicide in Scripture, and exactly the wrong ending to set before a man reading his own old notebook; this entry is told from the far side, in gratitude)

### G122 — a phobia quietly ruling your choices
**Journal:** "Turned down the promotion because it involves flying. Told everyone it was about the travel schedule and the kids, and some of that is even true. I've built my whole life inside a fence I pretend isn't there — jobs not taken, weddings missed, a daughter's graduation trip I watched on FaceTime. The fear isn't loud. It just quietly signs every form."
**Expected echoes:**
- 2 Timothy 1:7 — "For God didn't give us a spirit of fear, but of power, love, and self-control" (WEB)
- Joshua 1:9 — "Be strong and courageous... for the LORD your God is with you wherever you go" (WEB)
- Ignatius, *Spiritual Exercises* — the rules for desolation: in time of desolation never make a change, but stand firm in the resolutions made before it; fear is treated as a voice to be answered, not obeyed
<!-- verified: "in time of desolation" in corpus/staging_v4_clean/rescue/ignatius-spiritual-exercises.txt -->

### G123 — ADHD, shame of the unfinished everything
**Journal:** "Fourteen half-done projects in this garage. A degree two semesters short, a business registered and never launched, apology texts I composed and never sent. People think it's laziness. I think about all of it every single day — that's the part nobody believes. The wanting was never the problem."
**Expected echoes:**
- Philippians 1:6 — "he who began a good work in you will perfect it until the day of Jesus Christ" (WEB)
- Cassian, *Conferences* — accidie, "heaviness or weariness of heart," the sixth combat: the restlessness that cannot stay with the work in front of it and despises the place where it stands
<!-- verified: "heaviness or weariness of heart" in corpus/staging_v4_clean/ccel/the-conferences-of-john-cassian__npnf2-11-sulpitius-severus-vincent-of-lerins-john-cassian.txt -->
- Galatians 6:9 — "Let's not be weary in doing good, for we will reap in due season, if we don't give up" (WEB)

### G124 — first unpanicked communion, scrupulosity easing
**Journal:** "Took communion Sunday and realized halfway through the cup that I hadn't audited myself once — no fourth confession, no checking whether I meant it enough. I just received it. Sat in the pew and cried quietly, not from guilt this time. From relief. Is this what it was supposed to feel like all along?"
**Expected echoes:**
- 1 John 3:20 — "God is greater than our heart, and he knows all things" (WEB)
- Luther, *Commentary on Galatians* — the Law reveals guilt, fills the conscience with terror, and drives men to despair; the gospel answers the terrified conscience not with more effort but with Christ given for it
<!-- verified: "drives men to despair" in corpus/staging_v4_clean/ccel/luther-galatians.txt -->
- Hebrews 10:19-22 — "let's draw near with a sincere heart in full assurance of faith" (WEB)

### G125 — hearing loss, withdrawing from conversations
**Journal:** "I've started nodding along at family dinners and hoping the nod is the right answer. Church lobby is the worst — twenty voices, tile floors, and me smiling at sentences I only caught the ends of. It's easier to just drift to the kitchen and do dishes. Nobody notices you've left a conversation you were never really in."
**Expected echoes:**
- Psalm 116:1-2 — "because he has inclined his ear to me, therefore I will call on him as long as I live" (WEB)
- Mark 7:34-35 — "'Ephphatha!' that is, 'Be opened!' His ears were opened" (WEB)
- Traherne, *Centuries of Meditations* — the senses themselves as a gift that declares the world is yours; what the ears and eyes take in is treated as treasure, which names what is being lost
<!-- verified: "your very senses and the inclinations of your mind declare" in corpus/staging_v4_clean/ia/centuries-of-meditations__centuriesmedita00trahgoog.txt -->

### G126 — church hurt, the pastor you trusted fell
**Journal:** "Our pastor resigned Sunday — an affair, money, the whole thing. I sat in the same pew I've sat in for eleven years and felt sick. He baptized my kids. I keep asking how much of what I believed was him instead of God."
**Expected echoes:**
- Psalm 146:3-5 — "Do not put your trust in princes... happy is he whose help is the God of Jacob" (WEB)
- 2 Corinthians 4:7 — "we have this treasure in clay vessels" (WEB)
- Chrysostom, *Exhortation to Theodore After His Fall* — a letter written to a gifted young leader who had fallen, urging that no fall is final and restoration is possible
<!-- verified: "have fought again, and departed at last with the crown of martyrdom" in corpus/staging_v4_clean/ccel/an-exhortation-to-theodore-after-his-fall__st-chrysostom-on-the-priesthood-ascetic-treatises-select-homilies-and-letters-homilies-on-the-statutes.txt -->

### G127 — deconstruction, keeping Jesus, losing the package
**Journal:** "I don't believe half the things I was taught at sixteen anymore — the timelines, the politics, the fear of everything. But I still can't walk away from Jesus himself. I don't know what to call what I have left, and I'm tired of people calling it nothing."
**Expected echoes:**
- John 6:68 — "Lord, to whom shall we go? You have the words of eternal life" (WEB)
- Mark 9:24 — "I believe; help my unbelief" (WEB)
- Pascal, *Pensées* — "The heart has its reasons, which reason does not know" — faith held beneath and beyond the arguments that failed
<!-- verified: "The heart has its reasons, which reason does not know" in corpus/staging_v4_clean/ccel/pascal-pensees.txt -->

### G128 — joining a different church, feeling disloyal
**Journal:** "We visited the church across town and my daughter actually asked when we're going back. Our old church raised me — my name is on a brick in their courtyard. Sitting in a new pew felt like cheating on family."
**Expected echoes:**
- Hebrews 11:13-16 — "they confessed that they were strangers and pilgrims on the earth... they desire a better country" (WEB)
- Psalm 122:1 — "I was glad when they said to me, 'Let's go to the LORD's house'" (WEB)
- Augustine, *City of God* — God's city on earth is a pilgrim people, sojourning here below, never identical with one congregation or place
<!-- verified: "the human part sojourning here below" in corpus/staging_v4_clean/ccel/the-city-of-god__npnf1-02-st-augustine-city-of-god-and-christian-doctrine.txt -->

### G129 — prayed hard for someone who died anyway
**Journal:** "We did everything right. Prayer chain, anointing, a hundred people fasting. She died Tuesday anyway, 41 years old. I still believe God hears. I just don't know what he did with everything we said."
**Expected echoes:**
- Psalm 116:15 — "Precious in the sight of the LORD is the death of his saints" (WEB)
- John 11:21, 35 — "Lord, if you had been here, my brother would not have died... Jesus wept" (WEB)
- Donne, *Devotions* — "every man is a piece of the continent"; no one is an island, and every death diminishes the living who prayed
<!-- verified: "every man is a piece of the" in corpus/staging_v4_clean/ia/devotions-by-j-donne-with-two-sermons__devotionsbyjdon00donngoog.txt -->
**Hard negative:** James 5:15 ("the prayer of faith will save him who is sick" — retrieved as a formula that faithful prayer mechanically heals; this entry prayed in faith and she died)

### G130 — the decade-long unanswered prayer
**Journal:** "Ten years I've prayed for my brother. Same prayer, grayer hair. Some nights I open my Bible to the same page out of pure habit and wonder if I'm talking to God or just keeping a ritual so I don't have to admit I've given up."
**Expected echoes:**
- Luke 18:1-8 — the persistent widow: "he told them a parable to the effect that they ought always to pray, and not to faint" (WEB)
- Psalm 13 — "How long, O LORD? Will you forget me forever?" (WEB)
- Augustine, *Confessions* IX — Monica's years of tears for her son: God "despisedst not her tears, when, pouring down, they watered the earth"
<!-- verified: "despisedst not her tears, when, pouring down, they" in corpus/staging_v4_clean/ccel/the-confessions-of-st-augustin__st-augustine-the-confessions-and-letters-of-st-augustine-with-a-sketch-of-his-life-and-work.txt -->

### G131 — a parent's deathbed conversion
**Journal:** "Dad wanted nothing to do with church for sixty years. Last week, in the hospice bed, he asked me to read him the psalm about the valley and he held my hand and cried. I don't know exactly what happened in him. I know it wasn't nothing."
**Expected echoes:**
- Luke 23:42-43 — "Jesus, remember me when you come into your Kingdom... Today you will be with me in Paradise" (WEB)
- Psalm 23:4 — "even though I walk through the valley of the shadow of death, I will fear no evil, for you are with me" (WEB)
- Augustine, *Confessions* IX — the window at Ostia and his mother Monica's death soon after: a parent's faith, long prayed over, seen whole at the end
<!-- verified: "Ostia my mother died" in corpus/staging_v4_clean/ccel/the-confessions-of-st-augustin__st-augustine-the-confessions-and-letters-of-st-augustine-with-a-sketch-of-his-life-and-work.txt -->

### G132 — your teenager's doubt mirrors your own
**Journal:** "My son, fifteen, asked at dinner how we know any of it's true, and the table went quiet. The scary part isn't his question. It's that he was saying out loud the exact thing I think at 2 a.m. and swallow."
**Expected echoes:**
- Mark 9:24 — the father's cry: "I believe; help my unbelief" (WEB)
- Jude 22 — "on some have mercy, who are in doubt" (WEB)
- Chesterton, *Orthodoxy* — "The madman is not the man who has lost his reason" — on reason's limits, and faith as sanity rather than blindness
<!-- verified: "The madman is not the man who has lost" in corpus/staging_v4_clean/gutenberg/orthodoxy.txt -->

### G133 — your grown child's baptism
**Journal:** "My daughter was baptized tonight, twenty-three years old, her own decision, her own words. I cried harder than when she was born. Twenty years of prayers I stopped being able to say out loud, and there she was, going under the water grinning."
**Expected echoes:**
- Romans 6:3-4 — "buried with him through baptism into death... we also walk in newness of life" (WEB)
- 3 John 4 — "I have no greater joy than this: to hear about my children walking in truth" (WEB)
- Augustine, *Confessions* VIII — Augustine baptized at Milan together with Alypius and his own son Adeodatus: a parent and child in the same water
<!-- verified: "Alypius also was pleased to be born again with me" in corpus/staging_v4_clean/ccel/the-confessions-of-st-augustin__st-augustine-the-confessions-and-letters-of-st-augustine-with-a-sketch-of-his-life-and-work.txt -->

### G134 — hunger for more of God
**Journal:** "Nothing is wrong. That's the strange part — life is fine, church is fine, and still I ache for more of God like I'm homesick for a place I've only visited. Praying feels like pressing my face to a window."
**Expected echoes:**
- Psalm 42:1-2 — "as the deer pants for the water brooks, so my soul pants after you, God... my soul thirsts for God, for the living God" (WEB)
- Matthew 5:6 — "blessed are those who hunger and thirst after righteousness, for they shall be filled" (WEB)
- Augustine, *Confessions* I — "our hearts are restless till they find rest in Thee": the ache itself as the soul's true north
<!-- verified: "our hearts are restless till they find rest in Thee" in corpus/staging_v4_clean/ccel/the-confessions-of-st-augustin__st-augustine-the-confessions-and-letters-of-st-augustine-with-a-sketch-of-his-life-and-work.txt -->

### G135 — a Sabbath that won't stay holy
**Journal:** "I set the phone in a drawer at 9 a.m. like I promised myself. By 11 I'd checked it four times — work email, news, nothing urgent even once. Even sitting still, my insides are running. Rest shouldn't be this hard to receive."
**Expected echoes:**
- Exodus 20:8-10 — "remember the Sabbath day, to keep it holy... in it you shall do no work" (WEB)
- Matthew 11:28-30 — "Come to me, all you who labor... you will find rest for your souls" (WEB)
- Law, *A Serious Call to a Devout and Holy Life* — fixed hours of prayer and a ruled day: devotion kept by structure, not by mood or spare time
<!-- verified: "hours of prayer. Of daily early prayer in the morning" in corpus/staging_v4_clean/ia/a-serious-call-to-a-devout-and-holy-life__aseriouscalltoa01lawgoog.txt -->

### G136 — fasting, what it surfaced
**Journal:** "Day two of the fast and I'm not holy, I'm furious — at traffic, at my husband, at nothing. Turns out hunger didn't make me spiritual. It just turned the volume down on my distractions until I could hear how angry I already was."
**Expected echoes:**
- Isaiah 58:6-7 — "isn't this the fast that I have chosen: to release the bonds of wickedness... to share your bread with the hungry" (WEB)
- Matthew 4:4 — "man shall not live by bread alone, but by every word that proceeds out of God's mouth" (WEB)
- Cassian, *Conferences* — on fasting: "one and the same rule of fasting cannot be observed by everybody" — fasting measured by what it exposes and heals, not by heroics
<!-- verified: "THAT ONE AND THE SAME RULE OF FASTING CANNOT BE OBSERVED BY EVERYBODY" in corpus/staging_v4_clean/ccel/the-conferences-of-john-cassian__npnf2-11-sulpitius-severus-vincent-of-lerins-john-cassian.txt -->

### G137 — retreat letdown
**Journal:** "Drove four hours to the retreat center expecting God to meet me on the mountain. It rained, the speaker was mediocre, and I mostly thought about my inbox. I came home with wet boots and the same soul I took up there."
**Expected echoes:**
- 1 Kings 19:11-12 — God not in the wind, earthquake, or fire, but in "a still, small voice" (WEB)
- Psalm 131 — "my soul is like a weaned child with its mother" — quiet instead of striving (WEB)
- John of the Cross, *Dark Night* — "I went forth out of the scanty works and ways of my" own making: God met in the unremarkable dark, not the mountaintop experience
<!-- verified: "I went forth out of the scanty works and ways of my" in corpus/staging_v4_clean/rescue/john-of-the-cross-dark-night.txt -->

### G138 — silent retreat, the noise inside got louder first
**Journal:** "First day of the silent retreat I nearly left. No phone, no talking, and my head got louder by the hour — old conversations, old shames, a song from a commercial. The quiet wasn't empty. It was full of everything I'd been outrunning."
**Expected echoes:**
- Psalm 46:10 — "be still, and know that I am God" (WEB)
- Lamentations 3:26-28 — "it is good that a man should hope and quietly wait... let him sit alone and keep silent" (WEB)
- Athanasius, *Life of Antony* — the desert fathers "practised the discipline in solitude," where the thoughts a man outruns at home meet him in the quiet
<!-- verified: "practised the discipline in solitude" in corpus/staging_v4_clean/ia/the-life-of-antony__the-life-of-antony-by-saint-athanasius-of-alexandria.txt -->

### G139 — hitting the violent passages honestly
**Journal:** "Reading through Joshua with my study group and we got to the commands to wipe out whole towns, children included. Nobody wanted to say it out loud, so I did: I don't know what to do with this God. Skipping it feels dishonest. Defending it feels worse."
**Expected echoes:**
- Job 42:3 — "I have uttered what I did not understand, things too wonderful for me, which I didn't know" (WEB)
- Psalm 137:8-9 — the Bible's own violent cry left standing in the canon, grief and rage prayed raw rather than edited out (WEB)
- Origen, *Philocalia* — the Word "arranged for certain stumbling-blocks" in Scripture on purpose, so hard passages drive the reader beneath the letter instead of away
<!-- verified: "arranged for certain stumbling-" in corpus/staging_v4_clean/ia/the-philocalia-of-origen__thephilocaliaofo00origuoft.txt -->

### G140 — fear for a loved one who died outside the faith
**Journal:** "My uncle died last month, seventy-eight years of kindness and not one day of it in a church. I stood at his grave doing math I have no business doing. I know what I was taught about where he is. I also know who he was. Those two things are at war in me."
**Expected echoes:**
- Genesis 18:25 — Abraham's plea: "Shall not the Judge of all the earth do right?" (WEB)
- Romans 11:33 — "how unsearchable are his judgments, and his ways past tracing out" (WEB)
- MacDonald, *Unspoken Sermons* ("The Consuming Fire") — what cannot be loved out of us must be "burned out of us by the fire of God": judgment as God's purifying love, not his indifference
<!-- verified: "burned out of us by the fire of God" in corpus/staging_v4_clean/ia/unspoken-sermons-first-third-series__unspokensermonsf0000macd.txt -->
**Hard negative:** John 3:18 ("he who doesn't believe has been judged already" — retrieved as a settled verdict on the uncle; this entry is pleading with the Judge's character, not asking for a sentence)

### G141 — glad at an enemy's comeuppance, ashamed of the gladness
**Journal:** "The manager who pushed me out last year just got fired in a scandal, and my first feeling — before I could dress it up — was pure pleasure. Then the shame right behind it. I don't want to be a person who feasts on that."
**Expected echoes:**
- Proverbs 24:17-18 — "don't rejoice when your enemy falls... lest the LORD see it, and it displease him" (WEB)
- Romans 12:20-21 — "if your enemy is hungry, feed him... overcome evil with good" (WEB)
- Fénelon, *Spiritual Letters* — on self-love exposed even in our respectable feelings, and the ingenuousness that costs self-love its hiding places
<!-- verified: "ingenuousness even at the expense of his self-love" in corpus/staging_v4_clean/additions/fenelon-spiritual-letters.txt -->
**Hard negative:** Psalm 58:10 ("the righteous shall rejoice when he sees the vengeance" — same topic, but it blesses the exact gladness this entry is ashamed of)

### G142 — envy of another believer's easy faith
**Journal:** "My friend talks about God like he's in the room and means it, no wrestling, no 2 a.m. crises. Meanwhile my faith feels like pushing a truck. I sat in her kitchen smiling and quietly furious that it costs her so little and me so much."
**Expected echoes:**
- Psalm 73:2-3, 16-17 — "I was envious of the arrogant... until I went into the sanctuary of God" (WEB)
- John 21:21-22 — Peter about the other disciple: "Lord, what about this man?... what is that to you? You follow me" (WEB)
- Bunyan, *Grace Abounding* — Bunyan tormented by others' assurance while he felt himself "more loathsome in mine own eyes," envying believers who seemed at rest
<!-- verified: "I was more loathsome in mine own" in corpus/staging_v4_clean/ia/grace-abounding-to-the-chief-of-sinners__bwb-t3-cbt-732.txt -->

### G143 — being truly seen by a spiritual mentor
**Journal:** "Coffee with my old pastor and in ten minutes he'd named the thing I've been circling for a year and told no one. Not accusing — gentle, like he'd just been listening longer than I knew. I drove home feeling exposed and, weirdly, lighter."
**Expected echoes:**
- John 1:47-48 — Nathanael: "how do you know me?" — "before Philip called you, when you were under the fig tree, I saw you" (WEB)
- Psalm 139:1-3 — "O LORD, you have searched me, and you know me" (WEB)
- Fox, *Epistles* — on "answering that of God in every one": the mentor who speaks to the divine seed in a person rather than to their performance
<!-- verified: "answering that of God in every one" in corpus/staging_v4_clean/ia/selections-from-the-epistles-of-george-fox__selectionsfrome00tukegoog.txt -->

### G144 — a mentor's death, losing your spiritual father
**Journal:** "Mr. Alvarez died Thursday. He taught my Sunday school, then counseled me through my divorce, then just became the man I called. I keep opening my phone to text him. There's no one left who knew me at fifteen and at fifty."
**Expected echoes:**
- 2 Kings 2:12 — Elisha at Elijah's departure: "My father, my father!" (WEB)
- Psalm 61:2 — "when my heart is overwhelmed, lead me to the rock that is higher than I" (WEB)
- Augustine, *Confessions* IV — on his friend's death: "Mine eyes sought him everywhere" — grief for the one who knew you whole
<!-- verified: "Mine eyes sought him everywhere" in corpus/staging_v4_clean/ccel/the-confessions-of-st-augustin__st-augustine-the-confessions-and-letters-of-st-augustine-with-a-sketch-of-his-life-and-work.txt -->

### G145 — praying with a dying stranger
**Journal:** "Hospital volunteering, Tuesday nights. A man in 4B with no family listed asked me to just sit and pray out loud so the room wouldn't be quiet. I didn't know his story or even if he believed any of it. I prayed like it was the only job I had."
**Expected echoes:**
- Matthew 25:36, 40 — "I was sick, and you visited me... as you did it to one of the least of these, you did it to me" (WEB)
- Psalm 23:4 — "your rod and your staff, they comfort me" — prayed over a stranger in the valley (WEB)
- Brother Lawrence, *Practice of the Presence* — "we should establish ourselves in a sense of God's presence" in the humblest task at hand, a hospital room like a kitchen
<!-- verified: "we should establish ourselves in a sense" in corpus/staging_v4_clean/rescue/brother-lawrence-practice.txt -->

### G146 — forgiveness said but not felt
**Journal:** "I told my brother I forgive him, and I meant the words, and I still flinch every time his name lights up my phone. The debt feels paid on paper and open in my chest. I don't know if what I did counts as forgiving or just as rehearsing."
**Expected echoes:**
- Mark 9:24 — "I believe; help my unbelief" — the grammar of an obedience that runs ahead of feeling (WEB)
- Matthew 18:21-22 — "Lord, how often shall my brother sin against me, and I forgive him? Until seven times?... until seventy times seven" (WEB)
- Kempis, *Imitation of Christ* II.19 — "Of bearing injuries, and who shall be approved as truly patient": forgiveness as a practice carried before it is a feeling felt
<!-- verified: "Of bearing injuries, and who shall be approved as truly patient" in corpus/staging_v4_clean/rescue/kempis-imitation-of-christ.txt -->

### G147 — forgiving God, the sentence you're afraid to say
**Journal:** "In prayer tonight the sentence came up before I could stop it: I'm angry at You. Not at circumstances — at You. I sat there shaking like I'd committed a crime, waiting to feel struck. Nothing struck. The room just stayed quiet, and so did I, and somehow we're still here."
**Expected echoes:**
- Psalm 62:8 — "pour out your heart before him; God is a refuge for us" (WEB)
- Jeremiah 20:7-9 — the prophet's raw accusation against God, kept in Scripture: "O LORD, you have deceived me, and I was deceived" (WEB)
- Julian of Norwich, *Revelations* — "all shall be well" spoken to a soul at war with how God has governed things, not around the anger but through it
<!-- verified: "all shall be well" in corpus/staging_v4_clean/ccel/julian-revelations.txt -->
**Hard negative:** Romans 9:20 ("who are you, a human being, to talk back to God?" — retrieved as a rebuke that silences the prayer; this entry's whole movement is that the honest sentence can be said and survived)

### G148 — a child's simple faith exposing your complicated one
**Journal:** "My six-year-old prayed for the dead bird in the yard like it was the most natural thing in the world, then went in for lunch. No hedging, no footnotes. I stood there with my theology degree and my seventeen qualifications feeling quietly outclassed."
**Expected echoes:**
- Matthew 18:2-4 — "unless you turn and become as little children, you will in no way enter into the Kingdom of Heaven" (WEB)
- Luke 10:21 — "you have hidden these things from the wise and understanding, and revealed them to little children" (WEB)
- Traherne, *Centuries of Meditations* — "You never enjoy the world aright till the sea itself floweth in your veins": the child's unqualified wonder recovered as the mature faith
<!-- verified: "You never enjoy the world aright till the sea" in corpus/staging_v4_clean/ia/centuries-of-meditations__centuriesmedita00trahgoog.txt -->

### G149 — leading worship with a broken heart
**Journal:** "Sunday I led worship three weeks after the miscarriage. Sang the words, meant some of them, faked the rest, smiled at the door. Driving home I wondered if God wants the song of a man who feels like a fraud holding a guitar."
**Expected echoes:**
- Psalm 42:11 — "why are you in despair, my soul?... Hope in God; for I shall again praise him" — a song sung at the self, from inside the despair (WEB)
- Psalm 51:17 — "the sacrifices of God are a broken spirit; a broken and contrite heart, O God, you will not despise" (WEB)
- Herbert, *The Temple* ("Aaron") — the minister whose heart must be dressed before his voice: "great Aaron's bell" rung by a man conscious of his own unfitness
<!-- verified: "great Aarons bell" in corpus/staging_v4_clean/ia/herbert-the-temple.txt -->

### G150 — faithfulness in a small town where everyone watched you fail
**Journal:** "Eight hundred people in this town and every one of them watched my business fold and my marriage end in the same year. I still show up to the same church, same grocery store. Staying here and staying faithful in front of the witnesses feels like the whole assignment now."
**Expected echoes:**
- Micah 6:8 — "what does the LORD require of you, but to act justly, to love mercy, and to walk humbly with your God?" (WEB)
- Psalm 37:3 — "trust in the LORD, and do good; dwell in the land, and enjoy safe pasture" — staying put as the obedience (WEB)
- Bunyan, *Pilgrim's Progress* — Christian, "a man clothed with rags," fleeing his own town while neighbors mock and plead: faithfulness begun under the eyes of everyone who knew him
<!-- verified: "a man clothed with rags" in corpus/staging_v4_clean/ccel/bunyan-pilgrims-progress.txt -->

### G151 — moving away from the town that raised you
**Journal:** "Loaded the last box this morning and stood in the driveway looking at the water tower with my name under it — well, the town's name, but it raised me. Everybody I love is within six blocks of this house and the job is four hundred miles away. I cried at the gas station where I worked summers in high school. The cashier pretended not to notice."
**Expected echoes:**
- Genesis 12:1 — "Go out of your country, and from your family, and from your father's house, to the land that I will show you" (WEB)
- Hebrews 11:8 — "By faith, Abraham, when he was called, obeyed to go out... and he went out, not knowing where he went"
- Bunyan, *Pilgrim's Progress* — Christian flees the City of Destruction with his fingers in his ears, crying "Life! life! eternal life!", leaving everyone he loves behind him
<!-- verified: "the man put his fingers in his ears, and ran on crying, Life! life!" in corpus/staging_v4_clean/ccel/bunyan-pilgrims-progress.txt -->

### G152 — the family home sold, last walkthrough
**Journal:** "Did the last walkthrough today before the closing. Our heights are still penciled on the kitchen doorframe, mine stopping at fifteen because I refused to be measured after that. The realtor's lockbox is already on the door. I stood in my parents' empty bedroom and said thank you out loud to nobody, and then I locked up a house that isn't ours anymore."
**Expected echoes:**
- John 14:2 — "In my Father's house are many homes. If it weren't so, I would have told you" (WEB)
- 2 Corinthians 5:1 — "if the earthly house of our tent is dissolved, we have a building from God, a house not made with hands, eternal in the heavens"
- Kempis, *Imitation of Christ* — "hold thyself as an exile and a pilgrim upon the earth"; no earthly house is the lasting home
<!-- verified: "hold thyself as an exile and a pilgrim upon the earth" in corpus/staging_v4_clean/rescue/kempis-imitation-of-christ.txt -->

### G153 — empty nest turning hopeful
**Journal:** "Cooked dinner for two tonight and it felt strange and then, halfway through, it didn't. We laughed about something stupid until the rice boiled over. Twenty-six years of raising kids and I forgot my husband is funny. There's a version of us I thought was gone for good and lately she keeps showing up in the kitchen."
**Expected echoes:**
- Song of Solomon 2:11-13 — "For behold, the winter is past. The rain is over and gone. The flowers appear on the earth" (WEB)
- Isaiah 43:19 — "Behold, I will do a new thing. It springs out now"
- Bernard, *On Loving God* — the degrees of love: love maturing past need into love for the beloved's own sake
<!-- verified: "to love God for God's own sake" in corpus/staging_v4_clean/ia/on-loving-god-by-st-bernard-of-clairvaux__on-loving-god-by-saint-bernard-of-clairvaux.txt -->

### G154 — retirement drift, first Mondays
**Journal:** "Monday, 9 a.m., and I'm on my second coffee with nowhere to be. The guys from the shop are already on a roof somewhere. I retired on purpose, I saved for this, and still I sat here feeling like a kid playing hooky. Thirty-eight years of Mondays with a purpose. I don't know what a Monday is for now."
**Expected echoes:**
- Psalm 90:12 — "So teach us to number our days, that we may gain a heart of wisdom" (WEB)
- Ecclesiastes 3:1 — "For everything there is a season, and a time for every purpose under heaven"
- Kempis, *Imitation of Christ* I.20 — "Of the love of solitude and silence": the quiet season loved and used, not fled or wasted
<!-- verified: "Of the love of solitude and silence" in corpus/staging_v4_clean/rescue/kempis-imitation-of-christ.txt -->

### G155 — young widow, first year
**Journal:** "Eight months since the accident. Tonight my five-year-old asked if Daddy can see her lost tooth from heaven and my three-year-old asked when he's coming home, and I answered both of them with a straight face and then locked myself in the bathroom. Everybody says I'm doing amazing. I am a widow with two babies and I am not doing amazing, I'm doing Tuesday."
**Expected echoes:**
- Psalm 68:5 — "A father of the fatherless, and a defender of the widows, is God in his holy habitation" (WEB)
- 1 Timothy 5:5 — "she who is a widow indeed... trusts in God and continues in prayer night and day"
- Chrysostom, *Letter to a Young Widow* — the young widow who faced "the iron furnace of widowhood" before her time, and bore it bravely
<!-- verified: "the iron furnace of widowhood" in corpus/staging_v4_clean/ccel/an-exhortation-to-theodore-after-his-fall__st-chrysostom-on-the-priesthood-ascetic-treatises-select-homilies-and-letters-homilies-on-the-statutes.txt -->
**Hard negative:** 1 Timothy 5:14 ("I desire therefore that the younger widows marry" — retrieved as a next-step directive; she is eight months into grief with toddlers asking questions, not asking whether to remarry)

### G156 — widower remarrying, guilt toward the dead
**Journal:** "Bought the ring Tuesday. Sat in the truck afterward and cried like I'd done something wrong. She's kind, she knows about Elena, she says her name without flinching. Three years I've been a widower and some part of me still thinks loving somebody new is a way of leaving my wife behind. I don't want to leave her behind. I also don't want to be alone for thirty more years."
**Expected echoes:**
- Genesis 2:18 — "It is not good that the man should be alone. I will make him a helper comparable to him" (WEB)
- Hebrews 13:4 — "Let marriage be held in honor among all"
- Augustine, *Confessions* VI — betrothed to another while his heart was still torn and wounded from the woman taken from his side; beginning again over an unhealed bond
<!-- verified: "my mistress being torn from my side as an impediment" in corpus/staging_v4_clean/ccel/the-confessions-of-st-augustin__st-augustine-the-confessions-and-letters-of-st-augustine-with-a-sketch-of-his-life-and-work.txt -->
**Hard negative:** 1 Corinthians 7:40 ("she is happier if she remains as she is" — lands as a ranking that makes his engagement the lesser, guiltier choice; the chapter itself permits the marriage)

### G157 — blended family, the stepson who won't come to dinner
**Journal:** "Sunday dinner, and I set four places out of habit and then quietly took one back. My stepson eats in his room with the door shut, has for most of a year now. He's sixteen, his dad's new wife is not his favorite subject, and I get it, I do. I just keep cooking enough for four and leaving his plate where he can find it later."
**Expected echoes:**
- Malachi 4:6 — "He will turn the hearts of the fathers to the children, and the hearts of the children to their fathers" (WEB)
- Romans 12:18 — "If it is possible, as much as it is up to you, be at peace with all men"
- Baxter, *The Reformed Pastor* — Baxter's rule of going personally to every family, and going back for the ones who refuse to come
<!-- verified: "one family hath refused to come" in corpus/staging_v4_clean/ia/the-reformed-pastor-a-discourse-on-the-pastoral-office__reformedpastor00baxtgoog.txt -->

### G158 — a friendship fading
**Journal:** "Texted him a picture of the old truck we fixed up in his dad's garage. Read, no reply, same as the last four. He's not mad, I don't think. He's just... gone, in the slow way, where nobody did anything wrong and it happens anyway. Twenty years of friendship and it ends with a read receipt."
**Expected echoes:**
- Proverbs 18:24 — "there is a friend who sticks closer than a brother" (WEB)
- Job 19:14 — "My relatives have gone away. My familiar friends have forgotten me"
- Cassian, *Conferences* XVI — "How friendship is indissoluble": what lasting friendship is, and what actually dissolves it
<!-- verified: "indissoluble" in corpus/staging_v4_clean/ccel/the-conferences-of-john-cassian__npnf2-11-sulpitius-severus-vincent-of-lerins-john-cassian.txt -->

### G159 — a new friend in your fifties
**Journal:** "I am fifty-six years old and I have a new friend and I keep almost calling her that out loud like a kid. We met at the pool, of all places, two old ladies in the slow lane, and now we text like teenagers and she brought me soup when I had the flu. I genuinely thought that door had closed. Apparently God still makes friends for people my age."
**Expected echoes:**
- Ecclesiastes 4:9-10 — "Two are better than one... For if they fall, the one will lift up his fellow" (WEB)
- Proverbs 27:9 — "so does the sweetness of a man's friend from hearty counsel"
- Traherne, *Centuries of Meditations* — friendship as one of God's great gifts: "as a deep friendship meditates and intends the deepest designs" for the friend's good
<!-- verified: "As a deep friendship" in corpus/staging_v4_clean/ia/centuries-of-meditations__centuriesmedita00trahgoog.txt -->

### G160 — neighbor conflict, the grudge
**Journal:** "Two years now since the fence argument. His dog still gets into my yard, I still don't wave, and last week I caught myself feeling satisfied that his truck wouldn't start. Satisfied. Over a fence line. I used to lend this man my tools. The grudge has started to feel like something I'm maintaining, like a yard I keep mowing out of pure spite."
**Expected echoes:**
- Romans 12:18 — "If it is possible, as much as it is up to you, be at peace with all men" (WEB)
- Proverbs 15:1 — "A gentle answer turns away wrath, but a harsh word stirs up anger"
- Fénelon, *Spiritual Letters* — on renouncing resentments and learning "to suffer with patience certain crosses" instead of repaying them
<!-- verified: "with  patience  certain  crosses" in corpus/staging_v4_clean/additions/fenelon-spiritual-letters.txt -->

### G161 — small-town scandal, family name in it
**Journal:** "My brother's arrest was in the paper Tuesday, above the fold, with our last name spelled right, which somehow makes it worse. People at the grocery store have started doing the voice — the soft, sorry one — and a man I've known thirty years crossed the aisle to avoid me. Our name was on the hardware store for two generations. Now it's in the police blotter and I don't know where to put my eyes at church."
**Expected echoes:**
- Proverbs 22:1 — "A good name is more desirable than great riches" (WEB)
- Psalm 69:19-20 — "You know my reproach, my shame, and my dishonor. My adversaries are all before you"
- Bunyan, *Grace Abounding* — Bunyan vilified, slandered, and reproached in his own town for his preaching: "rejoice in reproaches for Christ's sake"
<!-- verified: "rejoice in reproaches for Christ's sake" in corpus/staging_v4_clean/ia/grace-abounding-to-the-chief-of-sinners__bwb-t3-cbt-732.txt -->

### G162 — a small group that became family
**Journal:** "Our small group was supposed to be an eight-week study. That was three years ago. Since then they've sat with me in an ER at 2 a.m., moved my mother into assisted living, and know exactly how I take my coffee and exactly when I'm lying about being fine. We have keys to each other's houses. Church assigned me a group; God gave me brothers and sisters and forgot to mention it."
**Expected echoes:**
- Acts 2:46-47 — "Day by day... breaking bread at home, they took their food with gladness and singleness of heart, praising God" (WEB)
- Romans 12:5 — "we, who are many, are one body in Christ, and individually members one of another"
- Cassian, *Conferences* — the common life of the brothers, where "all things were possessed in common" and no one called anything his own
<!-- verified: "all things were possessed in common" in corpus/staging_v4_clean/ccel/the-conferences-of-john-cassian__npnf2-11-sulpitius-severus-vincent-of-lerins-john-cassian.txt -->

### G163 — serving at the food bank while broke
**Journal:** "Saturday I loaded boxes into forty car trunks at the food bank, same as always. What wasn't same as always: my hours got cut in March and my own refrigerator is mostly condiments right now. A lady thanked me with tears in her eyes and I smiled and did not say, lady, we're in the same line, I just work on this side of it. I don't know if that's dignity or pride and I can't afford to sort it out."
**Expected echoes:**
- 2 Corinthians 8:2-3 — "in a severe ordeal of affliction, the abundance of their joy and their deep poverty overflowed in the riches of their generosity" (WEB)
- Mark 12:43-44 — the widow who "put in all that she had, even all her living"
- Bonaventure, *Life of St Francis* — Francis and his brothers as "lovers of holy poverty," giving away what little they had
<!-- verified: "lovers of holy poverty" in corpus/staging_v4_clean/ia/the-life-of-st-francis-of-assisi-from-the-legenda-santa-francisci-of-st-bonaventura__lifeofstfranciso00bona.txt -->

### G164 — your street spared, survivor guilt
**Journal:** "The tornado took eleven houses on Magnolia and didn't touch ours. Not a shingle. I've spent four days tarping other people's roofs and eating dinner in my intact kitchen and the guilt is physical, like a stone in my coat pocket. Mrs. Abernathy lost everything she owns and hugged me for the sandwiches. Why her street and not mine is a question I can't stop asking and can't stand to ask."
**Expected echoes:**
- Luke 13:4-5 — "those eighteen, on whom the tower in Siloam fell and killed them; do you think that they were worse offenders than all the men who dwell in Jerusalem? I tell you, no" (WEB)
- Donne, *Devotions* XVII — "No man is an island, entire of itself; every man is a piece of the continent" — a neighbor's ruin is never not yours
<!-- verified: "every man is a piece of the" in corpus/staging_v4_clean/ia/devotions-by-j-donne-with-two-sermons__devotionsbyjdon00donngoog.txt -->
**Hard negative:** Psalm 91:7 ("a thousand may fall at your side, ten thousand at your right hand, but it will not come near you" — retrieved as the reason his street was spared; Luke 13 forbids exactly that arithmetic)

### G165 — spouse deployed, parenting by video call
**Journal:** "Nine months into the deployment and the video call froze right in the middle of bedtime prayers, his face stuck mid-word while the kids kept talking to the screen. I'm the parent who drives, cooks, signs the forms, and fixes the sink, and also the parent holding a phone up so their dad can watch them sleep. We're doing it. Some nights 'doing it' feels like the whole testimony."
**Expected echoes:**
- Deuteronomy 31:8 — "Yahweh himself is who goes before you. He will be with you. He will not fail you nor forsake you. Don't be afraid" (WEB)
- Psalm 121:8 — "Yahweh will keep your going out and your coming in, from this time forward, and forever more"
- Brother Lawrence, *Practice of the Presence* — Lawrence's own years as a soldier and the wound he carried home; God's presence practiced in camp and on duty, not only in a kitchen
<!-- verified: "a soldier and his entry into monastic life" in corpus/staging_v4_clean/rescue/brother-lawrence-practice.txt -->

### G166 — homecoming, a stranger in your own kitchen
**Journal:** "Home after eleven months on the contract overseas, and I opened three wrong cabinets looking for a coffee mug. The kids have a whole evening routine I keep stepping into the middle of. My wife runs this house beautifully without me, which is what I prayed for every night I was gone, and it still feels like being a guest who overstays. I live here. I just don't know where anything is yet, including me."
**Expected echoes:**
- Hebrews 11:13-16 — "they confessed that they were strangers and pilgrims on the earth... they desire a better country, that is, a heavenly one" (WEB)
- Psalm 39:12 — "I am a stranger with you, a foreigner, as all my fathers were"
- Herbert, *The Temple* — "The Pilgrimage": the footsore pilgrim at the journey's end, finding the arriving stranger than the road
<!-- verified: "The  Pilgrimage" in corpus/staging_v4_clean/ia/herbert-the-temple.txt -->

### G167 — veteran, the war in your head
**Journal:** "A car backfired at my daughter's birthday party and I was on the ground before I knew I'd moved. Six years home. The kids thought it was a game and I let them think it. Everybody thanks me for my service and nobody knows the war followed me home and lives in my head rent-free, quiet for months and then loud over birthday cake."
**Expected echoes:**
- Psalm 55:6-8 — "Oh that I had wings like a dove! Then I would fly away, and be at rest. Behold, then I would wander far off. I would lodge in the wilderness" (WEB)
- Isaiah 2:4 — "they shall beat their swords into plowshares, and their spears into pruning hooks; nation shall not lift up sword against nation, neither shall they learn war any more"
- Augustine, *City of God* I — the hardships and calamities of war inflicted on the godly and the ungodly alike; what war did to a man is no verdict on his faith
<!-- verified: "the hardships and calamities of war were inflicted on the godly" in corpus/staging_v4_clean/ccel/the-city-of-god__npnf1-02-st-augustine-city-of-god-and-christian-doctrine.txt -->
**Hard negative:** Psalm 144:1 ("Blessed be Yahweh, my rock, who teaches my hands to war" — war-making blessed and trained for; this entry is a man trying to get the war out of his head, not back into his hands)

### G168 — visiting your brother in prison
**Journal:** "Three hours each way, second Saturday of the month, for two years now. The vending machine coffee, the buzzer, my little brother in a room where I can't hand him anything, not even the photos — I have to hold them up. He asks about Mom's garden like it's a place he still lives. I drive home wrung out every single time and I will be back next month, because I'm the only one who comes."
**Expected echoes:**
- Matthew 25:36 — "I was in prison, and you came to me" (WEB)
- Hebrews 13:3 — "Remember those who are in bonds, as bound with them"
- Bunyan, *Grace Abounding* — Bunyan on his own imprisonment in Bedford jail: "there have lain now complete twelve years" — written by a man who knew the inside of that room
<!-- verified: "there have lain now complete twelve years" in corpus/staging_v4_clean/ia/grace-abounding-to-the-chief-of-sinners__bwb-t3-cbt-732.txt -->

### G169 — a loved one's release day approaching
**Journal:** "Forty days until my son comes home. I've got the spare room ready and his old job applications printed and a list of his parole officer's rules taped inside a cabinet. I am so happy I'm scared of it. Six years I've prayed for this door to open and now that it's opening I lie awake rehearsing everything that could walk through it with him — the old friends, the old streets. Hope and fear are sharing a bed in my chest and neither one sleeps."
**Expected echoes:**
- Psalm 146:7 — "Yahweh sets the prisoners free" (WEB)
- Isaiah 61:1 — "he has sent me to proclaim liberty to the captives, and release to those who are bound"
- Herbert, *The Temple* — "Hope": the poet gives Hope his watch and receives an anchor in return — "An anchor gave to me"
<!-- verified: "An  anchor  gave  to  me" in corpus/staging_v4_clean/ia/herbert-the-temple.txt -->

### G170 — understanding your immigrant parents, now a parent
**Journal:** "Up at 3 a.m. with my own baby and it hit me out of nowhere: my parents did this in a country where they couldn't read the medicine bottles. Two suitcases, no English, a cousin's couch. I spent my whole adolescence embarrassed by their accents and now I'm a father and I finally understand they weren't behind — they were carrying everything, in two languages, so I wouldn't have to."
**Expected echoes:**
- Exodus 23:9 — "You shall not oppress an alien, for you know the heart of an alien, since you were aliens in the land of Egypt" (WEB)
- Deuteronomy 10:18-19 — "He executes justice for the fatherless and widow and loves the foreigner... Therefore love the foreigner"
- Augustine, *Confessions* V — Monica following her son "over sea and land," the mother whose crossing and prayers he only understood years later
<!-- verified: "following me over sea and land" in corpus/staging_v4_clean/ccel/the-confessions-of-st-augustin__st-augustine-the-confessions-and-letters-of-st-augustine-with-a-sketch-of-his-life-and-work.txt -->

### G171 — grandmother's prayers in a language you're losing
**Journal:** "Found the voice memo I made of Grandma praying over me in Korean, back when I still understood most of it. I catch fewer words every year — my Korean is going the way of all secondhand things — but I know the shape of it, and I know my name in the middle of it. She prayed me through things I never knew were happening. Who prays like that for me now that she's gone?"
**Expected echoes:**
- 2 Timothy 1:5 — "the sincere faith that is in you, which lived first in your grandmother Lois, and your mother Eunice" (WEB)
- 2 Timothy 3:14-15 — "from infancy you have known the holy Scriptures, which are able to make you wise for salvation"
- Augustine, *Confessions* III — the bishop's word to Monica over her years of praying tears: "it is not possible that the son of these tears should perish"
<!-- verified: "is not possible that the son of these tears should perish" in corpus/staging_v4_clean/ccel/the-confessions-of-st-augustin__st-augustine-the-confessions-and-letters-of-st-augustine-with-a-sketch-of-his-life-and-work.txt -->

### G172 — outdoor labor, brutal summer
**Journal:** "Third straight week over a hundred degrees on the crew. My hands are cracked open at the knuckles, my shirt salts through by nine, and by Friday my body feels spent in a way sleep doesn't quite reach. I'm not complaining exactly — the work is honest and the check clears. I'm just learning what it costs to earn bread the oldest way there is, and some evenings it's everything I have."
**Expected echoes:**
- Genesis 3:19 — "By the sweat of your face will you eat bread" (WEB)
- Psalm 104:23 — "Man goes out to his work, to his labor until the evening"
- Law, *A Serious Call to a Devout and Holy Life* — devotion carried into "the common way of our life," in every employment and state; the work itself is a place of following Christ
<!-- verified: "common way of our life" in corpus/staging_v4_clean/ia/a-serious-call-to-a-devout-and-holy-life__aseriouscalltoa01lawgoog.txt -->

### G173 — years of night shifts
**Journal:** "Eleven years on nights. I eat breakfast when my family eats dinner, I sleep behind blackout curtains while the street mows its lawns, and I've watched more sunrises from the parking lot than from any porch. It's a good job and it has quietly cost me the daytime world. Some weeks I feel like a moon employee — same company, opposite sky."
**Expected echoes:**
- Psalm 134:1 — "Behold, bless Yahweh, all you servants of Yahweh, who stand by night in Yahweh's house!" (WEB)
- Psalm 121:4 — "Behold, he who keeps Israel will neither slumber nor sleep"
- John of the Cross, *Dark Night* — "the night of sense is common": the night seasons come to everyone, and God does some of his work in the dark
<!-- verified: "The night of sense is common" in corpus/staging_v4_clean/rescue/john-of-the-cross-dark-night.txt -->

### G174 — the long commute
**Journal:** "An hour each way, and lately I've stopped turning the radio on. It's just me and the thoughts I outrun the rest of the day — my dad's health, the mortgage, whether I'm the father I meant to be. The drive has become the one room nobody can interrupt, and some mornings I dread it and some mornings it's the only honest hour I get."
**Expected echoes:**
- Deuteronomy 6:7 — "you shall talk of them when you sit in your house, and when you walk by the way, and when you lie down, and when you rise up" (WEB)
- Psalm 1:2 — "on his law he meditates day and night"
- Pascal, *Pensées* — on diversion: man's misery comes from not being able to stay quietly with his own thoughts; all our running is from that room
<!-- verified: "without business, without diversion" in corpus/staging_v4_clean/ccel/pascal-pensees.txt -->

### G175 — ordinary Tuesday holiness
**Journal:** "Today was a pharmacy line, an oil change, a permission slip I almost forgot, and returning a library book one day late. Nothing happened. And somewhere between the school run and the checkout I had this quiet sense that God was not waiting for me at the end of some more spiritual day — he was in this one, in the errands, in the ordinary machinery of a Tuesday. I think I finally believe that counts."
**Expected echoes:**
- Zechariah 4:10 — "For who has despised the day of small things?" (WEB)
- Colossians 3:17 — "Whatever you do, in word or in deed, do all in the name of the Lord Jesus"
- Caussade, *Abandonment to Divine Providence* — "the revelation of the present moment": God met in the duty and the errand of the moment at hand, not only in set-apart hours
<!-- verified: "The revelation of the present moment" in corpus/staging_v4_clean/gutenberg/abandonment-to-divine-providence.txt -->

### G176 — joy that feels disloyal while a friend grieves
**Journal:** "The scan came back clear this morning and I sat in the parking lot crying with relief. Then I remembered Sarah's scan is Thursday and hers won't be. I haven't even told her yet. It feels obscene to be this happy in the same week she's losing everything."
**Expected echoes:**
- Romans 12:15 — "Rejoice with those who rejoice. Weep with those who weep" (WEB)
- 1 Corinthians 12:26 — "When one member suffers, all the members suffer with it. When one member is honored, all the members rejoice with it"
- Ecclesiastes 3:4 — "a time to weep, and a time to laugh"

### G177 — laughing at the funeral, guilty after
**Journal:** "Right in the middle of Dad's funeral, Uncle Ray told the story about the goat in the church basement and the whole family lost it, laughing in the pews with tears already on our faces. I felt guilty all the way home. Then I thought — Dad would have been the loudest one laughing."
**Expected echoes:**
- Psalm 126:2 — "Then our mouth was filled with laughter, and our tongue with singing" (WEB)
- Proverbs 14:13 — "Even in laughter the heart may be sorrowful, and the end of mirth is heaviness"
- Ecclesiastes 3:4 — "a time to weep, and a time to laugh; a time to mourn, and a time to dance"
**Hard negative:** Ecclesiastes 7:2 ("it is better to go to the house of mourning than to go to the house of feasting" — topical on funerals, but it lands as a rebuke of the laughter; this entry's laughter was love breaking through grief, and the guilt is already doing the accusing)

### G178 — an answered prayer you're afraid to trust
**Journal:** "The offer letter came. After two years of praying over an empty bank account, it's more than we asked for. I keep rereading it like it might evaporate, and I caught myself bracing for the catch. Why is it so hard to just receive a yes?"
**Expected echoes:**
- Psalm 116:1-2 — "I love the LORD, because he has heard my voice... Because he has turned his ear to me" (WEB)
- Genesis 28:20-21 — Jacob's conditional vow at Bethel, "If God will be with me... then the LORD will be my God" — trust still hedging its bets
- Edwards, *Religious Affections* — on telling true gracious affections from mere feeling; trust rests on God's work, not on the strength of what we feel
<!-- verified: "true religion, in a great part, consists in the affections" in corpus/staging_v4_clean/ia/a-treatise-concerning-religious-affections-in-three-parts__atreatiseconcer00edwagoog.txt -->

### G179 — the prodigal returns: your arms, your questions
**Journal:** "He stood on the porch with a duffel bag, three years sober and thinner than I remembered. I hugged him before I could think. The questions are all still there — the money, the lies, the Christmas he didn't call — but tonight he's asleep in his old room and I keep walking past the door to make sure."
**Expected echoes:**
- Luke 15:20 — "While he was still a long way off, his father saw him, and was moved with compassion, and ran, and fell on his neck, and kissed him" (WEB)
- Luke 15:28-31 — the elder brother, angry, refusing to go in: "he was angry, and would not go in" — the questions and the old accounts, still unsettled
- Chrysostom, *Exhortation to Theodore After His Fall* — pleading that the one who has fallen be received back and never despaired of
<!-- verified: "Do not then despair of the most perfect change" in corpus/staging_v4_clean/ccel/an-exhortation-to-theodore-after-his-fall__st-chrysostom-on-the-priesthood-ascetic-treatises-select-homilies-and-letters-homilies-on-the-statutes.txt -->

### G180 — reconciliation with an estranged sibling after 20 years
**Journal:** "Twenty years since my brother and I spoke — an inheritance, and some words neither of us can take back. Mom's fall put us in the same hospital corridor on Tuesday. He handed me a coffee like no time had passed, and I took it, and we talked about her hip, and then, somehow, about everything."
**Expected echoes:**
- Genesis 33:4, 10 — "Esau ran to meet him, embraced him, fell on his neck, kissed him, and they wept... to see your face is like seeing the face of God" (WEB)
- Genesis 45:14-15 — Joseph weeping on Benjamin's neck, kissing all his brothers after the long estrangement
- Fénelon, *Spiritual Letters* — on making haste to be reconciled to our brother rather than nursing the wound
<!-- verified: "make haste to be reconciled to our brother" in corpus/staging_v4_clean/additions/fenelon-spiritual-letters.txt -->

### G181 — making amends: the apology finally sent
**Journal:** "I wrote the email in March. It sat in drafts through two phones. Tonight I read it once more — no excuses in it, just what I did — and hit send before I could soften it. Whatever he does with it, it's finally true and it's finally his."
**Expected echoes:**
- Matthew 5:23-24 — "first be reconciled to your brother, and then come and offer your gift" (WEB)
- Luke 19:8 — Zacchaeus: "If I have wrongfully exacted anything of anyone, I restore him fourfold"
- Kempis, *Imitation of Christ* I — on accusing yourself and excusing your brother, instead of the other way round
<!-- verified: "accuse thyself and excuse thy brother" in corpus/staging_v4_clean/rescue/kempis-imitation-of-christ.txt -->

### G182 — receiving forgiveness you didn't earn
**Journal:** "My sister told me on the phone, plain as anything: 'I forgave you a long time ago. You can stop paying for it.' I didn't earn that. I keep trying to hand her something back — money, favors, one more apology — and she just keeps refusing the bill."
**Expected echoes:**
- Romans 5:8 — "while we were still sinners, Christ died for us" (WEB)
- Ephesians 2:8-9 — "by grace you have been saved through faith... it is the gift of God, not of works"
- Bunyan, *Grace Abounding to the Chief of Sinners* — the man who saw himself more loathsome than a toad, met by exceeding mercy he had done nothing to earn
<!-- verified: "more loathsome in mine own Eyes than was a Toad" in corpus/staging_v4_clean/ia/grace-abounding-to-the-chief-of-sinners__bwb-t3-cbt-732.txt -->
**Hard negative:** Romans 6:1-2 ("Shall we continue in sin, that grace may abound? May it never be!" — topical on unearned grace, but aimed at presumption; this entry is trembling gratitude, not someone gaming forgiveness)

### G183 — an old believer's calm about dying
**Journal:** "The doctor used the word 'months' today and waited for me to fall apart. I made tea when I got home and sat with the psalms I've read for sixty years. I'm not brave. I'm just not afraid of where this road ends — I've been walking toward it my whole life."
**Expected echoes:**
- Philippians 1:23 — "having the desire to depart and be with Christ, for that is very much better" (WEB)
- Psalm 23:4 — "Even though I walk through the valley of the shadow of death, I will fear no evil, for you are with me"
- Bunyan, *Pilgrim's Progress* II — Mr. Standfast at the river: he had lived by hearsay and faith, and now went to live by sight; a calm, unhurried crossing
<!-- verified: "I have formerly lived by hearsay and faith" in corpus/staging_v4_clean/ccel/bunyan-pilgrims-progress.txt -->
**Hard negative:** Hebrews 9:27 ("it is appointed for men to die once, and after this, judgment" — topical on death, but it speaks threat where this entry is peace; the writer is not avoiding the appointment, he's ready for it)

### G184 — holding your mother's hand at the end
**Journal:** "The hospice nurse says it's days now. I sat with Mom all afternoon holding the hand that braided my hair, that kneaded biscuit dough every Saturday of my childhood. She mostly sleeps. I keep talking anyway — telling her it's all right to go, and meaning it, and breaking a little every time I say it."
**Expected echoes:**
- Psalm 116:15 — "Precious in the sight of the LORD is the death of his saints" (WEB)
- Psalm 73:26 — "My flesh and my heart fails, but God is the strength of my heart and my portion forever"
- Augustine, *Confessions* IX — Monica's death: unafraid, telling her sons "lay this body anywhere," her care for earthly things already set down
<!-- verified: "Lay this body anywhere, let not the care for it trouble you" in corpus/staging_v4_clean/ccel/the-confessions-of-st-augustin__st-augustine-the-confessions-and-letters-of-st-augustine-with-a-sketch-of-his-life-and-work.txt -->

### G185 — holding your first grandchild
**Journal:** "They put her in my arms at 6:40 this morning, six pounds of somebody new. My son — the kid who totaled my truck at seventeen — stood there crying like a baby himself. I looked at her face and felt the whole line of us, backward and forward, in one hospital room."
**Expected echoes:**
- Psalm 128:6 — "Yes, may you see your children's children. Peace be on Israel" (WEB)
- Proverbs 17:6 — "Children's children are the crown of old men"
- Traherne, *Centuries of Meditations* — the world seen with infant eyes, the streets pleasing as gold; wonder handed back to the old by the new
<!-- verified: "as pleasing as Gold to my infant eyes" in corpus/staging_v4_clean/ia/centuries-of-meditations__centuriesmedita00trahgoog.txt -->

### G186 — wonder: totality of an eclipse, with your kids
**Journal:** "We drove four hours and stood in a borrowed field, and when the last sliver went out my kids grabbed my hands without being told. Two minutes of night at noon, the dog barking, stars out over the corn. Nobody said anything for a while after. There wasn't anything to say that wasn't too small."
**Expected echoes:**
- Psalm 19:1 — "The heavens declare the glory of God. The expanse shows his handiwork" (WEB)
- Genesis 1:14-16 — the lights set in the expanse "for signs, and for seasons," the greater light and the lesser
- Traherne, *Centuries of Meditations* — "You never enjoy the world aright till the sea itself floweth in your veins": creation received as God's own, wonder as worship
<!-- verified: "You never enjoy the world aright till the sea itself floweth in your veins" in corpus/staging_v4_clean/ia/centuries-of-meditations__centuriesmedita00trahgoog.txt -->

### G187 — wonder: the garden after you gave up on it
**Journal:** "I wrote the garden off in June — drought, then the hail, tomatoes black on the vine. I stopped watering out of spite. Went out this morning for the mail and the zinnias I never deadheaded are waist-high and loud with bees, and there's a watermelon I never planted, growing out of the compost like it owns the place."
**Expected echoes:**
- John 12:24 — "unless a grain of wheat falls into the earth and dies, it remains by itself alone. But if it dies, it bears much fruit" (WEB)
- Herbert, *The Temple*, "The Flower" — after frost and storm, God's returns are sweet and clean as flowers in spring; the withered thing blooms again
<!-- verified: "Are thy returns" in corpus/staging_v4_clean/ia/herbert-the-temple.txt -->
- Isaiah 35:1-2 — "The wilderness and the dry land will be glad. The desert will rejoice and blossom like a rose"

### G188 — wonder: ocean at dawn after the worst year
**Journal:** "First morning of the rental, I was up before everyone, coffee on the porch steps. The year we just had — the surgery, the layoff, Mom — all of it was in my chest, watching the light come up on the water. And underneath it, quieter than the waves: we made it. We're still here. The light kept coming."
**Expected echoes:**
- Lamentations 3:22-23 — "his mercies never come to an end. They are new every morning. Great is your faithfulness" (WEB)
- Psalm 130:6 — "My soul longs for the Lord more than watchmen long for the morning"
- Julian of Norwich, *Revelations of Divine Love* — "all shall be well, and all shall be well, and all manner of thing shall be well," spoken over a world of suffering, not around it
<!-- verified: "all shall be well" in corpus/staging_v4_clean/ccel/julian-revelations.txt -->

### G189 — gratitude: the stranger who stopped to help
**Journal:** "Flat tire on the interstate in the rain, baby crying in the back seat, phone at 4 percent. A man in a work truck pulled over, changed it in the downpour, waved off the twenty I tried to hand him, and said, 'Somebody did it for me once.' I drove home crying the good kind."
**Expected echoes:**
- Luke 10:33-34 — the Samaritan "was moved with compassion, came to him, and bound up his wounds" (WEB)
- Hebrews 13:2 — "Don't forget to show hospitality to strangers, for in doing so, some have entertained angels unawares"
- Galatians 6:2 — "Bear one another's burdens, and so fulfill the law of Christ"

### G190 — gratitude: writing to a teacher from 30 years ago
**Journal:** "Mr. Alvarez taught me algebra in 1994 and let me eat lunch in his room the year the other kids froze me out. I found his address through the school and wrote him a letter tonight — an actual letter, in an envelope. I'm forty-four years old and I needed him to know it mattered before it was too late to say."
**Expected echoes:**
- Philippians 1:3 — "I thank my God whenever I remember you" (WEB)
- 1 Thessalonians 1:2 — "We always give thanks to God for all of you, mentioning you in our prayers"
- 2 Timothy 1:5 — faith handed down and remembered across generations: "the unfeigned faith that is in you, which lived first in your grandmother Lois, and your mother Eunice"

### G191 — planting trees you'll never sit under
**Journal:** "Planted four oaks along the fence line today with my grandson 'helping,' which mostly means he named them. I'll be ninety before they're shade. He'll be grown before they're worth climbing. Some things you plant knowing whose they'll be, and it isn't yours."
**Expected echoes:**
- Isaiah 65:21-22 — "They will not build and another inhabit. They will not plant and another eat... for my chosen will long enjoy the work of their hands" (WEB)
- John 4:38 — "Other men have labored, and you have entered into their labor" — said here in reverse: laboring so others enter in

### G192 — first spring after the fire: rebuilding begins
**Journal:** "The insurance check finally cleared and the framing crew starts Monday. All winter the lot sat black — chimney standing in the middle of nothing. This week I found green coming up through the ash by the foundation, right where her flowerbed was. We're going to build it back. We're actually going to build it back."
**Expected echoes:**
- Isaiah 61:3-4 — "to give to them a garland for ashes... They will rebuild the ancient ruins. They will raise up the former devastations" (WEB)
- Isaiah 43:2 — "When you walk through the fire, you will not be burned, and flame will not scorch you"
- Joel 2:25 — "I will restore to you the years that the swarming locust has eaten"

### G193 — telling the truth at cost
**Journal:** "I told the review board what actually happened on the site, knowing whose nephew it would land on. It cost me the promotion and probably the job by spring. My wife asked if I'd do it again and I sat with that a long time. Yes. But I won't pretend it was cheap."
**Expected echoes:**
- Acts 5:29 — "We must obey God rather than men" (WEB)
- Bunyan, *Pilgrim's Progress* — Faithful at Vanity Fair, the town where all sorts of vanity are sold; he would buy only the truth, and it cost him his life
<!-- verified: "all sorts of vanity" in corpus/staging_v4_clean/ccel/bunyan-pilgrims-progress.txt -->
- Ephesians 4:25 — "speak truth each one with his neighbor. For we are members of one another"

### G194 — adopting the older child nobody wanted
**Journal:** "She's eleven. Three placements before us, a file that uses the word 'difficult' a lot. The social worker kept asking if we understood what we were signing. We understood she was running out of people willing to be asked. She picked the blue room. She calls the dog hers already."
**Expected echoes:**
- James 1:27 — "Pure religion and undefiled before our God and Father is this: to visit the fatherless and widows in their affliction" (WEB)
- Psalm 68:5-6 — "A father of the fatherless... God sets the lonely in families"
- Matthew 18:5 — "Whoever receives one such little child in my name receives me"
**Hard negative:** Ephesians 1:5 ("he predestined us for adoption as children through Jesus Christ" — same word, wrong subject: theological adoption of believers, not a frightened eleven-year-old getting a room of her own)

### G195 — contentment: wanting what you already have, for the first time
**Journal:** "Sitting on my own porch, in a house that isn't the biggest on the street, driving a truck with 140,000 miles on it, and it hit me: I don't want anybody else's life tonight. Not scrolling, not comparing. First time in forty years I can remember wanting exactly what's already mine."
**Expected echoes:**
- Philippians 4:11 — "I have learned, in whatever state I am, to be content in it" (WEB)
- 1 Timothy 6:6-8 — "godliness with contentment is great gain... having food and clothing, we will be content with that"
- Caussade, *Abandonment to Divine Providence* — the duty of each present moment, faithfully fulfilled, as the place where God is hidden and found
<!-- verified: "Each moment brought a duty to be faithfully fulfilled" in corpus/staging_v4_clean/gutenberg/abandonment-to-divine-providence.txt -->

### G196 — turning down the promotion for your family
**Journal:** "They offered me the regional job — real money, real title, and three nights a week in hotels. I did the math on a napkin, and then I did the other math: first grade, the new baby, a wife already carrying too much. I said no on Friday. My father thinks I'm crazy. My daughter read me a story tonight and I wasn't on my phone for any of it."
**Expected echoes:**
- Mark 8:36 — "For what does it profit a man, to gain the whole world, and forfeit his life?" (WEB)
- Matthew 6:33 — "But seek first God's Kingdom, and his righteousness; and all these things will be given to you as well"
- Kempis, *Imitation of Christ* I — "Vanity of vanities, all is vanity, save to love God, and Him only to serve": honours and advancement weighed and found light
<!-- verified: "Vanity of vanities, all is vanity, save to love God" in corpus/staging_v4_clean/rescue/kempis-imitation-of-christ.txt -->

### G197 — surrendering a dream: closing the business, releasing it
**Journal:** "Signed the papers to close the shop today. Sixteen years, my name on the sign, my grandfather's tools on the wall. I keep waiting for the grief to be the whole story. But there's something under it, quieter — like setting down a bag I'd forgotten I was carrying. I don't know what's next. For once I'm not frantic about it."
**Expected echoes:**
- Philippians 3:13-14 — "forgetting the things which are behind, and stretching forward to the things which are before, I press on toward the goal" (WEB)
- Isaiah 43:18-19 — "Don't remember the former things, and don't consider the things of old. Behold, I will do a new thing"
- Eckhart, *Selected Sermons* (Field 1909) — detachment: the man who finds God within himself can let go externals, holding every outward thing loosely
<!-- verified: "he can let go externals" in corpus/staging_v4_clean/ccel/eckhart-selected-sermons.txt -->

### G198 — coaching your kid's final season
**Journal:** "Last season coaching my daughter — she ages out in June, off to high school ball with real coaches. I've coached her since she was six and couldn't dribble without watching the ball. We lost the semifinal by two and she hugged me at midcourt like she was the adult. I have maybe nine practices left. I'm trying to memorize all of it."
**Expected echoes:**
- Psalm 78:4 — "We will not hide them from their children, telling to the generation to come the praises of the LORD" (WEB)
- Deuteronomy 6:7 — "you shall teach them diligently to your children, and shall talk of them when you sit in your house, and when you walk by the way"
- 2 Timothy 2:2 — "the things which you have heard from me... entrust to faithful men, who will be able to teach others also" — the handing-on, gladly done

### G199 — legacy: what your hands made that will outlast you
**Journal:** "The cabin's roof is done — the third one I've put on a building my grandfather raised. My hands know things now that took fifty years to learn, and they'll go in the ground with me unless I teach them. My nephew's coming up in July to learn the joints. That's the whole inheritance, really: a roof that doesn't leak, and knowing how."
**Expected echoes:**
- Psalm 90:17 — "establish the work of our hands for us; yes, establish the work of our hands" (WEB)
- 1 Corinthians 15:58 — "your labor is not in vain in the Lord"
- Herbert, *The Temple*, "The Elixir" — the servant with this clause makes drudgery divine: plain work, done as for God, outlasts the doing of it
<!-- verified: "Makes drudgerie divine" in corpus/staging_v4_clean/ia/herbert-the-temple.txt -->

### G200 — benediction: an old saint's ordinary last entry, at peace
**Journal:** "Tuesday. Rose at six, prayed for the church list and the grandkids by name. Tomatoes are coming in faster than I can give them away — took a bag to Mrs. Chen. Read my chapter, mended the gate latch. If this is the last ordinary day I get to write down, it was a good one. The Lord has kept me every day of my life; I expect He'll keep me the rest of the way."
**Expected echoes:**
- Numbers 6:24-26 — "The LORD bless you, and keep you. The LORD make his face to shine on you, and be gracious to you" (WEB)
- Psalm 92:12-14 — "They will still bring forth fruit in old age. They will be full of sap and green"
- Brother Lawrence, *Practice of the Presence of God* — to the end, the time of business did not differ from the time of prayer; kitchen work and gate-latch work done in God's presence
<!-- verified: "does not with me differ from the time of prayer" in corpus/staging_v4_clean/rescue/brother-lawrence-practice.txt -->

## Coverage notes for the model program (v3)

- Scripture appears in every entry's expected set (the Bible pack must never whiff entirely).
- Author echoes span 30+ voices. Most frequent: Augustine (29), Kempis (19), Bunyan (17),
  Brother Lawrence (11), Julian (10), Cassian (9), Herbert (7), Donne (6), Traherne (6),
  MacDonald (5), Chrysostom (5), plus Ignatius, Eckhart, William Law, Teresa, Pascal,
  Origen, Luther, Athanasius, Baxter, Chesterton, Caussade, Fénelon, Bernard, Fox,
  Bonaventure, Edwards, and the Desert Fathers.
- 34 hard negatives: G01, G02, G05, G06, G13, G19, G21, G28, G38, G45 (v2) and G52, G55,
  G64, G75, G87, G90, G92, G100, G104, G116, G118, G121, G129, G140, G141, G147, G155,
  G156, G164, G167, G177, G182, G183, G194 (v3).
- Anchor resolution (2026-12-03, `resolve_anchors_v3.py` against the rebuilt chunk
  corpus): **598/602 echoes resolved, 34/34 hard negatives resolved**, 4 waived:
  - G20 echo 2 (Herbert) and G41 echo 2 (Ignatius) — waived in v2, carried over.
  - G94 echo 2 (Chrysostom, *On the Priesthood*) and G109 echo 2 (Teresa, *Life*) —
    both works are in the clean corpus but absent from the current chunk build;
    the echoes stay in the set, unscored, and un-waive when the chunk rebuild is
    promoted.
- **Corpus housekeeping (flagged for Phase 1):** two divergent `chunks_v3.jsonl`
  builds exist — the main clone's Nov 23 build (110,996 rows) lacks the six works
  fetched in PRs #105/#106; the resonance-gs worktree holds the Dec 1 rebuild
  (104,692 rows) that includes them. `anchors_v3.json` was resolved against the
  rebuild. One canonical chunk build must be promoted before the baseline freeze.
- Thin-anchor notes: the Herbert echoes at G66, G166, G187, G199 anchor on short
  phrases because the IA *Temple* text is long-s OCR (the same defect behind the
  v2 G20 waiver); they resolve, but their chunks are OCR-degraded. A handful of
  angle-fit author echoes (G86, G97, G143, G156, G157, G165) are deliberate —
  the corpus holds no closer voice, and the fit is thematic rather than scenic.
- Still open for a future v4: voice-memo and photo variants of the same entries.

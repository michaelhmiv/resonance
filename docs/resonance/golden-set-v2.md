# Golden set v2 — embedding bake-off instrument (hardened 2026-12-01)

Modern journal entries written the way people actually write today, each hand-matched
to the passages that genuinely echo it. The bake-off embeds these entries and checks
whether the expected echoes land in the top results. Michael reviews the *matches* —
the question per entry is: "are these the echoes a pastor would pick?"

Scoring per entry: recall@10 (any expected echo in top 10), recall@3 for the first-listed
(primary) echo. Hard negatives must NOT appear in the top 10.

**What changed from v1 (2026-12-01, for the quantization head-to-head):**
- Hard negatives expanded from 4 to 10 (added at G02, G05, G19, G28, G38, G45) —
  topical-but-wrong is the first failure a smaller model commits.
- Origen echoes added (G13, G26), cited from the *Philocalia*, the Origen text in the
  clean chunk corpus. (*Against Celsus* is a library work but is not in the clean
  corpus, so it cannot be an echo until it is chunked.)
- Eckhart echo added at G10 (Field 1909, *Selected Sermons*, on Luke 10:42 —
  sanctification/separation from all creatures). The Field sermons text was missing
  from the clean corpus in v1, which made G24's Eckhart echo unretrievable; it is
  added to the corpus on the same branch as this file.
- Desert Fathers echo added at G18 (Macarius in Budge's *Paradise* — the brother
  made to reveal his thoughts, and given encouragement).
- Every v1 entry, journal text, and expected echo is otherwise unchanged.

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

## Coverage notes for the bake-off (v2)
- Scripture appears in every entry's expected set (the Bible pack must never whiff entirely).
- Author echoes span: Augustine (4), Kempis (3), Brother Lawrence (2), John of the Cross (2),
  Teresa (1), Julian (1), Pascal (1), Ignatius (1), Herbert (1), Origen (2), Eckhart (2),
  Desert Fathers (1).
- 10 hard negatives (G01, G02, G05, G06, G13, G19, G21, G28, G38, G45) — topical-but-wrong
  results are the failure mode this app cannot afford, and the first one a shrunken
  model commits.
- Corpus fixes landed with v2: Eckhart's *Selected Sermons* (Field 1909, the library
  manifest's own CCEL source) added to the clean corpus, making the G10/G24 Eckhart
  echoes retrievable. Origen is represented by the *Philocalia*; *Against Celsus*
  remains unchunked and out of the echo pool.
- Still open for a future v3: voice-memo and photo variants of the same entries.

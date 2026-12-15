"""Writes classes_india.json: Indian vegetables and fruits we do NOT sell today (new classes), and extra
search terms for the products we do sell.

New classes let the lens say "That looks like ivy gourd" instead of forcing the photo onto the nearest product.
Each row: key | name shown to customers | word used to check photos | Openverse searches | Commons categories |
species on iNaturalist (only observations marked as fruiting are used; "+" in front = leaves are sold, take all).
"""
import json

NEW = """
ivygourd|Ivy gourd (dondakaya, tindora)|ivy gourd|ivy gourd;tindora vegetable;kovakkai|Coccinia grandis|Coccinia grandis
pointedgourd|Pointed gourd (parwal)|pointed gourd|pointed gourd;parwal vegetable;potol|Trichosanthes dioica|Trichosanthes dioica
ashgourd|Ash gourd (boodida gummadi)|ash gourd, a large pale waxy melon|ash gourd;winter melon vegetable;wax gourd|Benincasa hispida|Benincasa hispida
spongegourd|Sponge gourd (nethi beera, gilki)|sponge gourd|sponge gourd;luffa cylindrica;smooth luffa|Luffa aegyptiaca|Luffa aegyptiaca
spinegourd|Spine gourd (boda kakara, kantola)|spiny gourd|spine gourd;kantola;teasel gourd;momordica dioica|Momordica dioica;Momordica cochinchinensis|Momordica dioica
capsicum|Capsicum|bell pepper|capsicum vegetable;bell peppers market|Bell peppers;Capsicum annuum (Bell pepper)|
zucchini|Zucchini|zucchini|zucchini vegetable|Zucchini;Courgettes|
broccoli|Broccoli|broccoli|broccoli head|Broccoli|
chayote|Chow chow (chayote)|chayote|chayote;chow chow vegetable|Sechium edule;Chayote|Sechium edule
corn|Sweet corn|corn on the cob|sweet corn cob;bhutta corn|Maize cobs;Corn cobs;Sweet corn|
babycorn|Baby corn|baby corn|baby corn|Baby corn|
plantain|Raw banana (aratikaya)|green plantain bananas|raw banana vegetable;green plantains|Plantains;Cooking bananas|
bananaflower|Banana flower (arati puvvu)|banana flower|banana blossom;banana flower vegetable|Banana flowers;Musa (inflorescences)|
jackfruit|Jackfruit (panasa)|jackfruit|jackfruit;jackfruit cut open;raw jackfruit|Artocarpus heterophyllus;Jackfruit;Artocarpus heterophyllus (fruit)|Artocarpus heterophyllus
yardlong|Yardlong beans (bobbarlu, karamani)|yardlong beans|yardlong beans;long beans vegetable;chinese long beans|Vigna unguiculata subsp. sesquipedalis;Vigna unguiculata|Vigna unguiculata
swordbean|Sword beans (tamma kaya)|sword bean pods|sword beans;canavalia gladiata;jack bean pods|Canavalia gladiata;Canavalia ensiformis|Canavalia gladiata;Canavalia ensiformis
wingedbean|Winged beans|winged beans|winged beans;psophocarpus tetragonolobus|Psophocarpus tetragonolobus|Psophocarpus tetragonolobus
sweetpotato|Sweet potato (chilagada dumpa)|sweet potatoes|sweet potatoes;shakarkandi|Ipomoea batatas (tubers);Sweet potatoes;Ipomoea batatas|
yam|Elephant foot yam (kanda, suran)|elephant foot yam tuber|elephant foot yam;suran yam tuber|Amorphophallus paeoniifolius;Amorphophallus paeoniifolius (tubers)|
taroroot|Taro root (chamagadda, arbi)|taro root tubers|taro root;arbi vegetable;eddoe taro corms|Taro corms;Colocasia esculenta (corms);Eddoes|
purpleyam|Yam (ratalu)|yam tubers|dioscorea alata tuber;purple yam tuber;yam tubers market|Dioscorea alata;Yams (Dioscorea)|
cassava|Tapioca (karra pendalam)|cassava roots|cassava root;tapioca root|Manihot esculenta (roots);Cassava roots;Cassava tubers|
lotusroot|Lotus root (kamal kakdi)|lotus root|lotus root;lotus root slices|Lotus roots;Nelumbo nucifera (rhizomes)|
turnip|Turnip (shalgam)|turnips|turnips vegetable;shalgam|Turnips;Brassica rapa subsp. rapa|
kohlrabi|Knol khol (kohlrabi)|kohlrabi|kohlrabi;knol khol|Kohlrabi|
turmericroot|Fresh turmeric (pasupu)|fresh turmeric root|fresh turmeric root;turmeric rhizome|Turmeric rhizomes;Curcuma longa (rhizomes);Turmeric;Curcuma longa|
shallot|Shallots (sambar onion)|shallots|shallots;small onions shallot|Shallots|
mushroom|Mushroom|edible button mushrooms|button mushrooms;oyster mushrooms food|Agaricus bisporus;Pleurotus ostreatus;Agaricus bisporus as food|
asparagus|Asparagus|asparagus spears|asparagus spears|Asparagus as food;Asparagus officinalis (spears);Green asparagus|
leek|Leek|leeks|leeks vegetable|Leeks;Allium ampeloprasum (Leek Group)|
celery|Celery|celery stalks|celery stalks|Celery;Apium graveolens var. dulce|
tamarind|Tamarind (chintapandu)|tamarind pods|tamarind pods;tamarind fruit|Tamarindus indica (fruit);Tamarinds;Tamarindus indica|Tamarindus indica
amla|Amla (usirikaya)|Indian gooseberry amla|amla fruit;indian gooseberry;phyllanthus emblica|Phyllanthus emblica;Phyllanthus emblica (fruit)|Phyllanthus emblica
turkeyberry|Turkey berry (usthikaya, sundakkai)|turkey berry|turkey berry;solanum torvum fruit|Solanum torvum;Solanum torvum (fruit)|Solanum torvum
greenchickpea|Green chickpeas (hara chana)|green chickpea pods|green chickpeas;hara chana;chickpea pods|Cicer arietinum;Chickpea pods|Cicer arietinum
pigeonpea|Fresh tur pods (kandikaya)|pigeon pea pods|pigeon pea pods;cajanus cajan pods|Cajanus cajan;Cajanus cajan (fruit)|Cajanus cajan
waterchestnut|Water chestnut (singhara)|water caltrop|water caltrop;singhara fruit;trapa natans fruit|Trapa natans (fruit);Trapa natans;Trapa bicornis;Trapa natans var. bispinosa|
bambooshoot|Bamboo shoots|bamboo shoots|bamboo shoots food|Bamboo shoots|
waterspinach|Water spinach (kalmi, thooti koora)|water spinach|water spinach;kangkong;ipomoea aquatica|Ipomoea aquatica;Ipomoea aquatica (food)|+Ipomoea aquatica
betelleaf|Betel leaves (tamalapaku)|betel leaves|betel leaves;paan leaves;piper betle|Piper betle;Betel leaves|+Piper betle
tulsi|Tulsi (holy basil)|holy basil plant|tulsi plant;holy basil;thai basil leaves|Ocimum tenuiflorum;Ocimum basilicum|+Ocimum tenuiflorum
parsley|Parsley|parsley|parsley bunch|Petroselinum crispum;Parsley|
lemongrass|Lemongrass (nimma gaddi)|lemongrass stalks|lemongrass stalks;lemongrass|Cymbopogon citratus;Lemongrass|
neem|Neem leaves (vepaku)|neem leaves|neem leaves;azadirachta indica|Azadirachta indica (leaves);Azadirachta indica|+Azadirachta indica
brahmi|Gotu kola (saraswathi aaku)|gotu kola leaves|gotu kola;centella asiatica;pennywort leaves|Centella asiatica|+Centella asiatica
mango|Mango (mamidi)|mangoes|mangoes market;raw green mango;ripe mango cut;alphonso mango|Mangifera indica (fruit);Mangoes;Mangifera indica;Mango cultivars|Mangifera indica
apple|Apple|apples|red apples;apples market;cut apple|Apples;Malus domestica (fruit);Apple cross sections|
orange|Orange (kamala)|oranges|oranges fruit;nagpur orange;orange segments|Oranges (fruit);Mandarin oranges;Citrus ×sinensis (fruit)|
mosambi|Sweet lime (battayi, mosambi)|green sweet limes|mosambi sweet lime;sweet lime fruit|Citrus limetta;Citrus ×limetta|
pomelo|Pomelo (pampara panasa)|pomelo|pomelo fruit;grapefruit|Pomelos;Citrus maxima;Grapefruits|Citrus maxima
watermelon|Watermelon (puchakaya)|watermelon|watermelon;watermelon slices|Watermelons;Citrullus lanatus;Watermelon slices|
muskmelon|Muskmelon (kharbuja)|muskmelon|muskmelon;cantaloupe melon|Cucumis melo;Cantaloupes;Muskmelons|
pineapple|Pineapple (anasa)|pineapple|pineapple fruit;pineapple slices|Pineapples;Ananas comosus (fruit);Sliced pineapples|
sapota|Sapota (chikoo)|sapodilla fruit|sapodilla fruit;chikoo;sapota fruit|Manilkara zapota;Manilkara zapota (fruit);Sapodilla|Manilkara zapota
custardapple|Custard apple (seethaphal)|custard apple|custard apple fruit;sitaphal;sugar apple annona|Annona squamosa;Annona squamosa (fruit);Annona reticulata|Annona squamosa
coconut|Coconut (kobbari)|coconuts|coconuts;tender coconut;coconut half|Coconuts;Cocos nucifera (fruit);Coconuts as food|
iceapple|Ice apple (thati munjalu)|ice apple palm fruit|ice apple palmyra;nungu fruit;borassus flabellifer fruit|Borassus flabellifer;Borassus flabellifer (fruit)|Borassus flabellifer
fig|Fig (anjeer)|figs|fresh figs;fig fruit cut|Figs;Ficus carica (fruit);Ficus carica|
dates|Dates (kharjuram)|dates fruit|dates fruit;fresh dates|Dates (fruit);Phoenix dactylifera (fruit)|
litchi|Litchi|lychees|lychee fruit;litchi|Litchi chinensis;Lychees;Litchi chinensis (fruit)|Litchi chinensis
jamun|Jamun (neredu)|jamun java plum fruit|jamun fruit;java plum;syzygium cumini|Syzygium cumini;Syzygium cumini (fruit)|Syzygium cumini
ber|Ber (regi pandu)|jujube fruit|ber fruit;jujube fruit;indian jujube|Ziziphus mauritiana;Ziziphus jujuba (fruit);Ziziphus jujuba|Ziziphus mauritiana
strawberry|Strawberry|strawberries|strawberries|Strawberries;Fragaria ×ananassa (fruit)|
starfruit|Star fruit (kamrakh)|star fruit|star fruit carambola|Averrhoa carambola;Averrhoa carambola (fruit);Carambola|Averrhoa carambola
dragonfruit|Dragon fruit|dragon fruit|dragon fruit;pitaya fruit|Pitayas;Hylocereus undatus (fruit);Dragon fruit|
kiwi|Kiwi|kiwi fruit|kiwifruit|Kiwifruit;Actinidia deliciosa (fruit)|
pear|Pear|pears|pears fruit|Pears;Pyrus communis (fruit)|
plum|Plum|plums|plums fruit|Plums;Prunus domestica (fruit)|
peach|Peach|peaches|peaches fruit|Peaches;Prunus persica (fruit)|
cherry|Cherry|cherries|cherries fruit|Cherries;Prunus avium (fruit)|
bael|Bael (maredu)|bael fruit|bael fruit;wood apple fruit;aegle marmelos|Aegle marmelos;Aegle marmelos (fruit)|Aegle marmelos
woodapple|Wood apple (velaga pandu)|wood apple|limonia acidissima;wood apple india|Limonia acidissima|Limonia acidissima
passionfruit|Passion fruit|passion fruit|passion fruit|Passiflora edulis (fruit);Passion fruits|Passiflora edulis
mulberry|Mulberry|mulberries|mulberry fruit|Morus (fruit);Morus nigra;Morus alba (fruit)|Morus alba
roseapple|Rose apple (gulabi jamun fruit)|rose apple wax apple|rose apple fruit;wax apple;water apple fruit|Syzygium samarangense;Syzygium jambos;Syzygium aqueum|Syzygium samarangense;Syzygium jambos
karonda|Karonda (vakkaya)|karonda fruit|karonda;carissa carandas|Carissa carandas|Carissa carandas
bilimbi|Bilimbi|bilimbi fruit|bilimbi|Averrhoa bilimbi|Averrhoa bilimbi
dryredchilli|Dry red chilli (endu mirchi)|dried red chillies|dried red chillies;red chillies drying|Dried chili peppers;Dried chillies|
"""

# Products we do sell: what they look like inside, unripe, spoiled, as varieties, in Indian markets.
MORE = """
cluster|cluster beans guar pods|cluster beans;gavar;guar pods;goru chikkudu|Cyamopsis tetragonoloba|Cyamopsis tetragonoloba
snake|snake gourd|snake gourd;chichinda;padwal;potlakaya|Trichosanthes cucumerina;Trichosanthes cucumerina (fruit)|Trichosanthes cucumerina
bottle|bottle gourd|bottle gourd market;lauki;sorakaya;opo squash|Lagenaria siceraria;Lagenaria siceraria (fruit)|
ridge|ridge gourd|ridge gourd;turai vegetable;angled luffa|Luffa acutangula|Luffa acutangula
cucumber|cucumber|sliced cucumber;indian cucumber;yellow cucumber|Cucumbers;Cucumis sativus (fruit);Sliced cucumbers|
okra|okra pods|okra market;cut okra;bhindi|Okra;Abelmoschus esculentus;Abelmoschus esculentus (fruit)|Abelmoschus esculentus
menthi|fenugreek leaves|methi;fenugreek plant|Trigonella foenum-graecum;Fenugreek leaves|+Trigonella foenum-graecum
coriander|coriander leaves|coriander bunch market|Coriandrum sativum;Coriander leaves|+Coriandrum sativum
palak|spinach leaves|palak;spinach bunch market|Spinacia oleracea;Spinach|+Spinacia oleracea
gongura|roselle leaves|gongura;ambadi leaves|Hibiscus sabdariffa;Hibiscus cannabinus|+Hibiscus sabdariffa
colocasia|taro leaves|taro leaf;colocasia leaf|Colocasia esculenta;Colocasia esculenta (leaves)|+Colocasia esculenta
moringaleaf|moringa leaves|moringa leaves|Moringa oleifera (leaves)|+Moringa oleifera
drumstick|moringa pods|moringa pods;drumstick vegetable india|Moringa oleifera (fruit);Moringa oleifera|Moringa oleifera
curry|curry leaves|curry leaves;kadi patta|Murraya koenigii;Bergera koenigii|+Bergera koenigii
agathi|agathi leaves|agathi;sesbania grandiflora leaves|Sesbania grandiflora|+Sesbania grandiflora
bathua|bathua goosefoot leaves|bathua|Chenopodium album|+Chenopodium album
basella|malabar spinach|malabar spinach;basella|Basella alba;Basella rubra|+Basella alba
purslane|purslane|purslane salad|Portulaca oleracea|+Portulaca oleracea
sorrel|sorrel leaves|sorrel leaves;green sorrel chukka|Rumex acetosa;Rumex vesicarius|+Rumex vesicarius
thota|amaranth leaves|amaranth leaves market;thotakura|Amaranthus tricolor;Amaranthus viridis;Amaranthus dubius|+Amaranthus tricolor
ponnaganti|sessile joyweed leaves|sessile joyweed|Alternanthera sessilis|+Alternanthera sessilis
mustard|mustard greens|mustard greens bunch|Brassica juncea;Brassica juncea (leaves)|
mint|mint leaves|pudina;mint bunch|Mentha spicata;Mint leaves|
frenchbean|french beans|french beans;green beans cut|Green beans;Phaseolus vulgaris (green beans)|
broadbean|flat lablab bean pods|lablab beans;sem beans;chikkudukaya|Lablab purpureus;Lablab purpureus (fruit)|Lablab purpureus
peas|green peas in pods|green peas shelled;pea pods market|Peas;Pisum sativum (fruit);Pea pods|
karela|bitter gourd|bitter gourd cut;karela|Momordica charantia;Momordica charantia (fruit)|Momordica charantia
brinjal|eggplant brinjal|green brinjal;small round brinjal;white eggplant;brinjal market|Eggplants;Solanum melongena;Solanum melongena (fruit)|Solanum melongena
pumpkin|pumpkin|indian pumpkin;pumpkin slice;kaddu|Cucurbita moschata;Cut pumpkins;Cucurbita moschata (fruit)|
radish|white radish|mooli radish;white radish market;daikon sliced|Daikon;Raphanus sativus;Raphanus sativus var. longipinnatus|
chilli|green chillies|green chillies market;cut green chilli|Green chili peppers;Chili peppers in India|
tomato|tomatoes|green unripe tomato;tomato sliced;cut tomato half|Tomatoes;Sliced tomatoes;Unripe tomatoes;Rotten tomatoes|
potato|potatoes|potato cut half;sprouted potatoes;red potatoes|Potatoes;Sprouting potatoes;Potato cross sections|
onion|onions|onion cut half;white onions;sprouted onion|Onions;Red onions;Sliced onions|
carrot|carrots|carrot sliced;red carrots india|Carrots;Sliced carrots|
beet|beetroot|beetroot sliced;beetroot cut|Beetroots;Beta vulgaris subsp. vulgaris (Conditiva Group)|
cabbage|cabbage|cabbage cut half;purple cabbage|Cabbages;Red cabbages;Cut cabbages|
cauli|cauliflower|cauliflower florets;cauliflower market|Cauliflowers|
ginger|ginger root|ginger cut;ginger market|Ginger;Zingiber officinale (rhizomes)|
garlic|garlic|garlic cloves peeled;garlic market|Garlic;Garlic cloves;Garlic bulbs|
lemon|lemons and limes|lemon cut half;nimbu;key lime|Limes;Lemons;Citrus ×aurantiifolia;Sliced lemons|
banana|bananas|elaichi banana;red banana;peeled banana|Bananas;Musa (fruit);Peeled bananas|
papaya|papaya|papaya cut half seeds;raw green papaya|Papayas;Carica papaya (fruit);Cut papayas|Carica papaya
guava|guava|guava cut pink;white guava;guavas india|Guavas;Psidium guajava;Psidium guajava (fruit)|Psidium guajava
grapes|green grapes|green grapes bunch;grapes market|Green grapes;White grapes;Grapes|
pomegranate|pomegranate|pomegranate seeds arils;pomegranate cut open|Pomegranates;Punica granatum (fruit);Opened pomegranates|Punica granatum
avocado|avocado|avocado cut half|Avocados;Persea americana (fruit)|
spring|spring onions|spring onion bunch market|Scallions;Allium fistulosum|
dill|dill leaves|dill bunch;shepu|Anethum graveolens;Dill|
kale|kale leaves|kale bunch|Kale|
lettuce|lettuce|lettuce market|Lettuce;Lactuca sativa|
"""


def rows(text, n):
    for line in text.strip().splitlines():
        p = [x.strip() for x in line.split("|")]
        assert len(p) == n, line
        yield p


def split(s):
    return [x.strip() for x in s.split(";") if x.strip()]


new = [{"key": k, "name": name, "word": w, "q": split(q), "commons": split(c), "taxon": split(t), "new": True}
       for k, name, w, q, c, t in rows(NEW, 6)]
more = [{"key": k, "word": w, "q": split(q), "commons": split(c), "taxon": split(t), "new": False}
        for k, w, q, c, t in rows(MORE, 5)]
sold = {c["key"] for c in json.load(open("classes.json"))["classes"]}
assert not sold & {c["key"] for c in new}
assert all(c["key"] in sold for c in more)
missing = sold - {c["key"] for c in more} - {"other"}
assert not missing, missing
json.dump(new + more, open("classes_india.json", "w"), indent=1, ensure_ascii=False)
print(len(new), "new,", len(more), "existing; openverse searches", sum(len(c["q"]) for c in new + more))

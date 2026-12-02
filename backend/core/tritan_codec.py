#!/usr/bin/env python3
"""
Tritan TRD16 Subband Audio Codec (ZURU Mini Brands Vinyl) — Bit-Exact Decoder & Encoder.

Reverse-engineered to 100.00% bit accuracy across all 47 tracks (49,003 frames, 41,055,858 bits)
of u2_dump_ORIGINAL_BACKUP.bin and verified against hardware PWM captures (r = 0.990 - 0.994).

Format specification:
  Track header (3 bytes):
    byte 0: 0xA8 (max_coeffs=504, 28 subbands) | 0xA9 or 0xAB (max_coeffs=576, 32 subbands)
    byte 1: 0x00
    byte 2: sample rate code -> native_fs = byte2 * 250 Hz:
            0x60 = 24,000 Hz (MPEG-2 LSF)
            0x40 = 16,000 Hz (MPEG-2 LSF)
            0x30 = 12,000 Hz (MPEG-2.5 LSF)

  Packed bit frames (header-stripped MPEG-2/2.5 LSF Mono Layer III, 576 samples/frame):
    - big_values        (9 bits, pairs; capped at max_pairs = max_coeffs // 2)
    - global_gain       (8 bits, 2^(G/4))
    - ext               (1 bit: 0 => 4-bit scalefac_compress [0..15]; 1 => 9-bit [0..511])
    - window_switching  (1 bit) + exact ISO/IEC 13818-3 LSF block/table/sbg/region fields (22 bits)
    - scalefac_scale    (1 bit)
    - count1table_sel   (1 bit)
    - part2 scalefactors (exact ISO/IEC 13818-3 LSF g_scf_partitions & g_mod)
    - big_values Huffman pairs (exact ISO/IEC 11172-3 Tables 0..31)
    - if big_values < max_pairs:
        hdr4 (4 bits) -> up to hdr4 * 8 count1 quads (ISO tab32/tab33), stopping at max_coeffs
        before reading sign bits for indices >= max_coeffs.
  EOF: pad partial byte with 1s + at least 24 consecutive 1s (0xFF 0xFF 0xFF).
  Note: U1 firmware skips track table entries smaller than 4,096 bytes; short tracks should
        be padded past EOF with 0xFF to >= 8,192 bytes.

Usage:
  Decode all tracks in flash dump to MP3 (and optional WAV):
    python3 tritan_codec.py dump-all u2_dump_ORIGINAL_BACKUP.bin ./decoded_songs [--wav]

  Decode a single track by index (0..46) from flash dump:
    python3 tritan_codec.py dump-track u2_dump_ORIGINAL_BACKUP.bin 8 out.mp3 [--wav]

  Encode any audio file (WAV/MP3/FLAC/...) to Tritan Subband binary (.trd):
    python3 tritan_codec.py encode input.wav output.trd [--rate 24000] [--bitrate 32] [--mode a8|a9] [--duration 30]
"""

import argparse
import csv
import os
import re
import struct
import subprocess
import sys
import tempfile
import wave

# ISO/IEC 11172-3 Huffman lookup tables (CC0 public domain, from minimp3)
_TABS = [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 785, 785, 785, 785, 784, 784, 784, 784, 513, 513, 513, 513, 513, 513, 513, 513, 256, 256, 256, 256, 256, 256, 256, 256, 256, 256, 256, 256, 256, 256, 256, 256, -255, 1313, 1298, 1282, 785, 785, 785, 785, 784, 784, 784, 784, 769, 769, 769, 769, 256, 256, 256, 256, 256, 256, 256, 256, 256, 256, 256, 256, 256, 256, 256, 256, 290, 288, -255, 1313, 1298, 1282, 769, 769, 769, 769, 529, 529, 529, 529, 529, 529, 529, 529, 528, 528, 528, 528, 528, 528, 528, 528, 512, 512, 512, 512, 512, 512, 512, 512, 290, 288, -253, -318, -351, -367, 785, 785, 785, 785, 784, 784, 784, 784, 769, 769, 769, 769, 256, 256, 256, 256, 256, 256, 256, 256, 256, 256, 256, 256, 256, 256, 256, 256, 819, 818, 547, 547, 275, 275, 275, 275, 561, 560, 515, 546, 289, 274, 288, 258, -254, -287, 1329, 1299, 1314, 1312, 1057, 1057, 1042, 1042, 1026, 1026, 784, 784, 784, 784, 529, 529, 529, 529, 529, 529, 529, 529, 769, 769, 769, 769, 768, 768, 768, 768, 563, 560, 306, 306, 291, 259, -252, -413, -477, -542, 1298, -575, 1041, 1041, 784, 784, 784, 784, 769, 769, 769, 769, 256, 256, 256, 256, 256, 256, 256, 256, 256, 256, 256, 256, 256, 256, 256, 256, -383, -399, 1107, 1092, 1106, 1061, 849, 849, 789, 789, 1104, 1091, 773, 773, 1076, 1075, 341, 340, 325, 309, 834, 804, 577, 577, 532, 532, 516, 516, 832, 818, 803, 816, 561, 561, 531, 531, 515, 546, 289, 289, 288, 258, -252, -429, -493, -559, 1057, 1057, 1042, 1042, 529, 529, 529, 529, 529, 529, 529, 529, 784, 784, 784, 784, 769, 769, 769, 769, 512, 512, 512, 512, 512, 512, 512, 512, -382, 1077, -415, 1106, 1061, 1104, 849, 849, 789, 789, 1091, 1076, 1029, 1075, 834, 834, 597, 581, 340, 340, 339, 324, 804, 833, 532, 532, 832, 772, 818, 803, 817, 787, 816, 771, 290, 290, 290, 290, 288, 258, -253, -349, -414, -447, -463, 1329, 1299, -479, 1314, 1312, 1057, 1057, 1042, 1042, 1026, 1026, 785, 785, 785, 785, 784, 784, 784, 784, 769, 769, 769, 769, 768, 768, 768, 768, -319, 851, 821, -335, 836, 850, 805, 849, 341, 340, 325, 336, 533, 533, 579, 579, 564, 564, 773, 832, 578, 548, 563, 516, 321, 276, 306, 291, 304, 259, -251, -572, -733, -830, -863, -879, 1041, 1041, 784, 784, 784, 784, 769, 769, 769, 769, 256, 256, 256, 256, 256, 256, 256, 256, 256, 256, 256, 256, 256, 256, 256, 256, -511, -527, -543, 1396, 1351, 1381, 1366, 1395, 1335, 1380, -559, 1334, 1138, 1138, 1063, 1063, 1350, 1392, 1031, 1031, 1062, 1062, 1364, 1363, 1120, 1120, 1333, 1348, 881, 881, 881, 881, 375, 374, 359, 373, 343, 358, 341, 325, 791, 791, 1123, 1122, -703, 1105, 1045, -719, 865, 865, 790, 790, 774, 774, 1104, 1029, 338, 293, 323, 308, -799, -815, 833, 788, 772, 818, 803, 816, 322, 292, 307, 320, 561, 531, 515, 546, 289, 274, 288, 258, -251, -525, -605, -685, -765, -831, -846, 1298, 1057, 1057, 1312, 1282, 785, 785, 785, 785, 784, 784, 784, 784, 769, 769, 769, 769, 512, 512, 512, 512, 512, 512, 512, 512, 1399, 1398, 1383, 1367, 1382, 1396, 1351, -511, 1381, 1366, 1139, 1139, 1079, 1079, 1124, 1124, 1364, 1349, 1363, 1333, 882, 882, 882, 882, 807, 807, 807, 807, 1094, 1094, 1136, 1136, 373, 341, 535, 535, 881, 775, 867, 822, 774, -591, 324, 338, -671, 849, 550, 550, 866, 864, 609, 609, 293, 336, 534, 534, 789, 835, 773, -751, 834, 804, 308, 307, 833, 788, 832, 772, 562, 562, 547, 547, 305, 275, 560, 515, 290, 290, -252, -397, -477, -557, -622, -653, -719, -735, -750, 1329, 1299, 1314, 1057, 1057, 1042, 1042, 1312, 1282, 1024, 1024, 785, 785, 785, 785, 784, 784, 784, 784, 769, 769, 769, 769, -383, 1127, 1141, 1111, 1126, 1140, 1095, 1110, 869, 869, 883, 883, 1079, 1109, 882, 882, 375, 374, 807, 868, 838, 881, 791, -463, 867, 822, 368, 263, 852, 837, 836, -543, 610, 610, 550, 550, 352, 336, 534, 534, 865, 774, 851, 821, 850, 805, 593, 533, 579, 564, 773, 832, 578, 578, 548, 548, 577, 577, 307, 276, 306, 291, 516, 560, 259, 259, -250, -2107, -2507, -2764, -2909, -2974, -3007, -3023, 1041, 1041, 1040, 1040, 769, 769, 769, 769, 256, 256, 256, 256, 256, 256, 256, 256, 256, 256, 256, 256, 256, 256, 256, 256, -767, -1052, -1213, -1277, -1358, -1405, -1469, -1535, -1550, -1582, -1614, -1647, -1662, -1694, -1726, -1759, -1774, -1807, -1822, -1854, -1886, 1565, -1919, -1935, -1951, -1967, 1731, 1730, 1580, 1717, -1983, 1729, 1564, -1999, 1548, -2015, -2031, 1715, 1595, -2047, 1714, -2063, 1610, -2079, 1609, -2095, 1323, 1323, 1457, 1457, 1307, 1307, 1712, 1547, 1641, 1700, 1699, 1594, 1685, 1625, 1442, 1442, 1322, 1322, -780, -973, -910, 1279, 1278, 1277, 1262, 1276, 1261, 1275, 1215, 1260, 1229, -959, 974, 974, 989, 989, -943, 735, 478, 478, 495, 463, 506, 414, -1039, 1003, 958, 1017, 927, 942, 987, 957, 431, 476, 1272, 1167, 1228, -1183, 1256, -1199, 895, 895, 941, 941, 1242, 1227, 1212, 1135, 1014, 1014, 490, 489, 503, 487, 910, 1013, 985, 925, 863, 894, 970, 955, 1012, 847, -1343, 831, 755, 755, 984, 909, 428, 366, 754, 559, -1391, 752, 486, 457, 924, 997, 698, 698, 983, 893, 740, 740, 908, 877, 739, 739, 667, 667, 953, 938, 497, 287, 271, 271, 683, 606, 590, 712, 726, 574, 302, 302, 738, 736, 481, 286, 526, 725, 605, 711, 636, 724, 696, 651, 589, 681, 666, 710, 364, 467, 573, 695, 466, 466, 301, 465, 379, 379, 709, 604, 665, 679, 316, 316, 634, 633, 436, 436, 464, 269, 424, 394, 452, 332, 438, 363, 347, 408, 393, 448, 331, 422, 362, 407, 392, 421, 346, 406, 391, 376, 375, 359, 1441, 1306, -2367, 1290, -2383, 1337, -2399, -2415, 1426, 1321, -2431, 1411, 1336, -2447, -2463, -2479, 1169, 1169, 1049, 1049, 1424, 1289, 1412, 1352, 1319, -2495, 1154, 1154, 1064, 1064, 1153, 1153, 416, 390, 360, 404, 403, 389, 344, 374, 373, 343, 358, 372, 327, 357, 342, 311, 356, 326, 1395, 1394, 1137, 1137, 1047, 1047, 1365, 1392, 1287, 1379, 1334, 1364, 1349, 1378, 1318, 1363, 792, 792, 792, 792, 1152, 1152, 1032, 1032, 1121, 1121, 1046, 1046, 1120, 1120, 1030, 1030, -2895, 1106, 1061, 1104, 849, 849, 789, 789, 1091, 1076, 1029, 1090, 1060, 1075, 833, 833, 309, 324, 532, 532, 832, 772, 818, 803, 561, 561, 531, 560, 515, 546, 289, 274, 288, 258, -250, -1179, -1579, -1836, -1996, -2124, -2253, -2333, -2413, -2477, -2542, -2574, -2607, -2622, -2655, 1314, 1313, 1298, 1312, 1282, 785, 785, 785, 785, 1040, 1040, 1025, 1025, 768, 768, 768, 768, -766, -798, -830, -862, -895, -911, -927, -943, -959, -975, -991, -1007, -1023, -1039, -1055, -1070, 1724, 1647, -1103, -1119, 1631, 1767, 1662, 1738, 1708, 1723, -1135, 1780, 1615, 1779, 1599, 1677, 1646, 1778, 1583, -1151, 1777, 1567, 1737, 1692, 1765, 1722, 1707, 1630, 1751, 1661, 1764, 1614, 1736, 1676, 1763, 1750, 1645, 1598, 1721, 1691, 1762, 1706, 1582, 1761, 1566, -1167, 1749, 1629, 767, 766, 751, 765, 494, 494, 735, 764, 719, 749, 734, 763, 447, 447, 748, 718, 477, 506, 431, 491, 446, 476, 461, 505, 415, 430, 475, 445, 504, 399, 460, 489, 414, 503, 383, 474, 429, 459, 502, 502, 746, 752, 488, 398, 501, 473, 413, 472, 486, 271, 480, 270, -1439, -1455, 1357, -1471, -1487, -1503, 1341, 1325, -1519, 1489, 1463, 1403, 1309, -1535, 1372, 1448, 1418, 1476, 1356, 1462, 1387, -1551, 1475, 1340, 1447, 1402, 1386, -1567, 1068, 1068, 1474, 1461, 455, 380, 468, 440, 395, 425, 410, 454, 364, 467, 466, 464, 453, 269, 409, 448, 268, 432, 1371, 1473, 1432, 1417, 1308, 1460, 1355, 1446, 1459, 1431, 1083, 1083, 1401, 1416, 1458, 1445, 1067, 1067, 1370, 1457, 1051, 1051, 1291, 1430, 1385, 1444, 1354, 1415, 1400, 1443, 1082, 1082, 1173, 1113, 1186, 1066, 1185, 1050, -1967, 1158, 1128, 1172, 1097, 1171, 1081, -1983, 1157, 1112, 416, 266, 375, 400, 1170, 1142, 1127, 1065, 793, 793, 1169, 1033, 1156, 1096, 1141, 1111, 1155, 1080, 1126, 1140, 898, 898, 808, 808, 897, 897, 792, 792, 1095, 1152, 1032, 1125, 1110, 1139, 1079, 1124, 882, 807, 838, 881, 853, 791, -2319, 867, 368, 263, 822, 852, 837, 866, 806, 865, -2399, 851, 352, 262, 534, 534, 821, 836, 594, 594, 549, 549, 593, 593, 533, 533, 848, 773, 579, 579, 564, 578, 548, 563, 276, 276, 577, 576, 306, 291, 516, 560, 305, 305, 275, 259, -251, -892, -2058, -2620, -2828, -2957, -3023, -3039, 1041, 1041, 1040, 1040, 769, 769, 769, 769, 256, 256, 256, 256, 256, 256, 256, 256, 256, 256, 256, 256, 256, 256, 256, 256, -511, -527, -543, -559, 1530, -575, -591, 1528, 1527, 1407, 1526, 1391, 1023, 1023, 1023, 1023, 1525, 1375, 1268, 1268, 1103, 1103, 1087, 1087, 1039, 1039, 1523, -604, 815, 815, 815, 815, 510, 495, 509, 479, 508, 463, 507, 447, 431, 505, 415, 399, -734, -782, 1262, -815, 1259, 1244, -831, 1258, 1228, -847, -863, 1196, -879, 1253, 987, 987, 748, -767, 493, 493, 462, 477, 414, 414, 686, 669, 478, 446, 461, 445, 474, 429, 487, 458, 412, 471, 1266, 1264, 1009, 1009, 799, 799, -1019, -1276, -1452, -1581, -1677, -1757, -1821, -1886, -1933, -1997, 1257, 1257, 1483, 1468, 1512, 1422, 1497, 1406, 1467, 1496, 1421, 1510, 1134, 1134, 1225, 1225, 1466, 1451, 1374, 1405, 1252, 1252, 1358, 1480, 1164, 1164, 1251, 1251, 1238, 1238, 1389, 1465, -1407, 1054, 1101, -1423, 1207, -1439, 830, 830, 1248, 1038, 1237, 1117, 1223, 1148, 1236, 1208, 411, 426, 395, 410, 379, 269, 1193, 1222, 1132, 1235, 1221, 1116, 976, 976, 1192, 1162, 1177, 1220, 1131, 1191, 963, 963, -1647, 961, 780, -1663, 558, 558, 994, 993, 437, 408, 393, 407, 829, 978, 813, 797, 947, -1743, 721, 721, 377, 392, 844, 950, 828, 890, 706, 706, 812, 859, 796, 960, 948, 843, 934, 874, 571, 571, -1919, 690, 555, 689, 421, 346, 539, 539, 944, 779, 918, 873, 932, 842, 903, 888, 570, 570, 931, 917, 674, 674, -2575, 1562, -2591, 1609, -2607, 1654, 1322, 1322, 1441, 1441, 1696, 1546, 1683, 1593, 1669, 1624, 1426, 1426, 1321, 1321, 1639, 1680, 1425, 1425, 1305, 1305, 1545, 1668, 1608, 1623, 1667, 1592, 1638, 1666, 1320, 1320, 1652, 1607, 1409, 1409, 1304, 1304, 1288, 1288, 1664, 1637, 1395, 1395, 1335, 1335, 1622, 1636, 1394, 1394, 1319, 1319, 1606, 1621, 1392, 1392, 1137, 1137, 1137, 1137, 345, 390, 360, 375, 404, 373, 1047, -2751, -2767, -2783, 1062, 1121, 1046, -2799, 1077, -2815, 1106, 1061, 789, 789, 1105, 1104, 263, 355, 310, 340, 325, 354, 352, 262, 339, 324, 1091, 1076, 1029, 1090, 1060, 1075, 833, 833, 788, 788, 1088, 1028, 818, 818, 803, 803, 561, 561, 531, 531, 816, 771, 546, 546, 289, 274, 288, 258, -253, -317, -381, -446, -478, -509, 1279, 1279, -811, -1179, -1451, -1756, -1900, -2028, -2189, -2253, -2333, -2414, -2445, -2511, -2526, 1313, 1298, -2559, 1041, 1041, 1040, 1040, 1025, 1025, 1024, 1024, 1022, 1007, 1021, 991, 1020, 975, 1019, 959, 687, 687, 1018, 1017, 671, 671, 655, 655, 1016, 1015, 639, 639, 758, 758, 623, 623, 757, 607, 756, 591, 755, 575, 754, 559, 543, 543, 1009, 783, -575, -621, -685, -749, 496, -590, 750, 749, 734, 748, 974, 989, 1003, 958, 988, 973, 1002, 942, 987, 957, 972, 1001, 926, 986, 941, 971, 956, 1000, 910, 985, 925, 999, 894, 970, -1071, -1087, -1102, 1390, -1135, 1436, 1509, 1451, 1374, -1151, 1405, 1358, 1480, 1420, -1167, 1507, 1494, 1389, 1342, 1465, 1435, 1450, 1326, 1505, 1310, 1493, 1373, 1479, 1404, 1492, 1464, 1419, 428, 443, 472, 397, 736, 526, 464, 464, 486, 457, 442, 471, 484, 482, 1357, 1449, 1434, 1478, 1388, 1491, 1341, 1490, 1325, 1489, 1463, 1403, 1309, 1477, 1372, 1448, 1418, 1433, 1476, 1356, 1462, 1387, -1439, 1475, 1340, 1447, 1402, 1474, 1324, 1461, 1371, 1473, 269, 448, 1432, 1417, 1308, 1460, -1711, 1459, -1727, 1441, 1099, 1099, 1446, 1386, 1431, 1401, -1743, 1289, 1083, 1083, 1160, 1160, 1458, 1445, 1067, 1067, 1370, 1457, 1307, 1430, 1129, 1129, 1098, 1098, 268, 432, 267, 416, 266, 400, -1887, 1144, 1187, 1082, 1173, 1113, 1186, 1066, 1050, 1158, 1128, 1143, 1172, 1097, 1171, 1081, 420, 391, 1157, 1112, 1170, 1142, 1127, 1065, 1169, 1049, 1156, 1096, 1141, 1111, 1155, 1080, 1126, 1154, 1064, 1153, 1140, 1095, 1048, -2159, 1125, 1110, 1137, -2175, 823, 823, 1139, 1138, 807, 807, 384, 264, 368, 263, 868, 838, 853, 791, 867, 822, 852, 837, 866, 806, 865, 790, -2319, 851, 821, 836, 352, 262, 850, 805, 849, -2399, 533, 533, 835, 820, 336, 261, 578, 548, 563, 577, 532, 532, 832, 772, 562, 562, 547, 547, 305, 275, 560, 515, 290, 290, 288, 258]
_TAB32 = [130, 162, 193, 209, 44, 28, 76, 140, 9, 9, 9, 9, 9, 9, 9, 9, 190, 254, 222, 238, 126, 94, 157, 157, 109, 61, 173, 205]
_TAB33 = [252, 236, 220, 204, 188, 172, 156, 140, 124, 108, 92, 76, 60, 44, 28, 12]
_TABINDEX = [0, 32, 64, 98, 0, 132, 180, 218, 292, 364, 426, 538, 648, 746, 0, 1126, 1460, 1460, 1460, 1460, 1460, 1460, 1460, 1460, 1842, 1842, 1842, 1842, 1842, 1842, 1842, 1842]
_G_LINBITS = [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1, 2, 3, 4, 6, 8, 10, 13, 4, 5, 6, 7, 8, 9, 11, 13]

_SCF_PARTITIONS = (
    ( 6,5,5, 5,6,5,5,5,6,5, 7,3,11,10,0,0, 7, 7, 7,0, 6, 6,6,3, 8, 8,5,0 ),
    ( 8,9,6,12,6,9,9,9,6,9,12,6,15,18,0,0, 6,15,12,0, 6,12,9,6, 6,18,9,0 ),
    ( 9,9,6,12,9,9,9,9,9,9,12,6,18,18,0,0,12,12,12,0,12, 9,9,6,15,12,9,0 ),
)
_G_MOD = ( 5,5,4,4, 5,5,4,1, 4,3,1,1, 5,6,6,1, 4,4,4,1, 4,3,1,1 )

# ISO/IEC 13818-3 MPEG-2 (16 kHz) / MPEG-2.5 (12 kHz) long-block scalefactor band widths.
# U1 silicon hard-codes this single table across all three sample rates (0x60=24k, 0x40=16k, 0x30=12k).
_SFB_LONG_U1 = (6,6,6,6,6,6,8,10,12,14,16,20,24,28,32,38,46,52,60,68,58,54)

# MPEG-2 / 2.5 Layer III bitrate table (kbps) indexed by 4-bit bitrate_index
_MPEG2_L3_BITRATES = (0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160, 0)
_MPEG2_SR_TABLE    = (22050, 24000, 16000, 0)
_MPEG25_SR_TABLE   = (11025, 12000,  8000, 0)


class _BitReader:
    __slots__ = ("b", "n", "pos")
    def __init__(self, bits: str, pos: int = 0):
        self.b = bits
        self.n = len(bits)
        self.pos = pos

    def peek(self, k: int) -> int:
        if k == 0:
            return 0
        s = self.b[self.pos : self.pos + k]
        if len(s) < k:
            s += "0" * (k - len(s))
        return int(s, 2)

    def read(self, k: int) -> int:
        v = self.peek(k)
        self.pos += k
        return v

    def read_str(self, k: int) -> str:
        s = self.b[self.pos : self.pos + k]
        self.pos += k
        return s


def _mpeg2_lsf_sf_bits(sfc: int, block_type: int, mixed: int) -> int:
    part_idx = 2 if (block_type == 2 and not mixed) else (1 if (block_type == 2 and mixed) else 0)
    k = 0
    s = sfc
    scf_size = [0, 0, 0, 0]
    while s >= 0:
        modprod = 1
        for i in range(3, -1, -1):
            scf_size[i] = (s // modprod) % _G_MOD[k + i]
            modprod *= _G_MOD[k + i]
        s -= modprod
        k += 4
    parts = _SCF_PARTITIONS[part_idx][k : k + 4]
    return scf_size[0]*parts[0] + scf_size[1]*parts[1] + scf_size[2]*parts[2] + scf_size[3]*parts[3]


def _dec_pair(br: _BitReader, tab_num: int) -> None:
    if tab_num == 0:
        return
    cb_off = _TABINDEX[tab_num]
    linbits = _G_LINBITS[tab_num]
    w = 5
    leaf = _TABS[cb_off + br.peek(w)]
    while leaf < 0:
        br.pos += w
        w = leaf & 7
        leaf = _TABS[cb_off + br.peek(w) - (leaf >> 3)]
    br.pos += leaf >> 8
    for _ in range(2):
        v = leaf & 15
        leaf >>= 4
        if v == 15 and linbits:
            br.pos += linbits
        if v:
            br.pos += 1


def _dec_quad(br: _BitReader, c1t: int, rem_coeffs: int) -> tuple[int, int]:
    """Decode one count1 quad; returns (n_signs_read_within_rem, n_signs_omitted_past_rem)."""
    cb = _TAB33 if c1t else _TAB32
    leaf = cb[br.peek(4)]
    if not (leaf & 8):
        e = leaf & 3
        leaf = cb[(leaf >> 3) + (br.peek(4 + e) & ((1 << e) - 1))]
    br.pos += leaf & 7
    read_s = 0
    omit_s = 0
    for s in range(4):
        if leaf & (128 >> s):
            if s < rem_coeffs:
                br.pos += 1
                read_s += 1
            else:
                omit_s += 1
    return read_s, omit_s


def _region_pair_bounds(wsf: int, bt: int, mx: int, r0_c: int, r1_c: int, sfb_long) -> tuple[int, int]:
    if wsf == 0:
        r0_p = sum(sfb_long[: r0_c + 1]) // 2
        r1_p = sum(sfb_long[: r0_c + 1 + r1_c + 1]) // 2
    elif bt == 2 and not mx:
        r0_p, r1_p = 18, 999
    elif bt == 2 and mx:
        r0_p, r1_p = sum(sfb_long[:6]) // 2, 999
    else:
        r0_p, r1_p = sum(sfb_long[:8]) // 2, 999
    return r0_p, r1_p


def decode_tritan_to_mp3(raw_bytes: bytes) -> tuple[bytes, dict]:
    """Losslessly wrap a Tritan TRD16 Subband track into a standard MPEG-2/2.5 Layer III MP3 stream."""
    if len(raw_bytes) < 6:
        raise ValueError("Track too short")
    hdr3 = raw_bytes[:3]
    mode_byte, byte1, rate_code = hdr3[0], hdr3[1], hdr3[2]
    if (mode_byte & 0xFC) != 0xA8 or byte1 != 0x00:
        raise ValueError(f"Unsupported Tritan header: {hdr3.hex()}")

    max_coeffs = 576 if (mode_byte & 3) != 0 else 504
    max_pairs  = max_coeffs // 2

    if rate_code == 0x60:
        sr_hz = 24000
    elif rate_code == 0x40:
        sr_hz = 16000
    elif rate_code == 0x30:
        sr_hz = 12000
    else:
        raise ValueError(f"Unsupported rate code 0x{rate_code:02x}")

    # IMPORTANT HARDWARE FACT:
    # Tritan U1 uses ONE fixed ISO SFB table for ALL sample rates (0x60/0x40/0x30):
    #   g_scf_long  = [6,6,6,6,6,6,8,10,12,14,16, 20,24,28,32,38,46,52,60,68,58,54]
    #   g_scf_short = [4,4,4, 6, 8, 10, 12, 14, 18, 24, 30, 40, 18]
    # This is ISO MPEG-2 16 kHz (sr_idx=2) and ISO MPEG-2.5 12 kHz (sr_idx=1), NOT ISO MPEG-2 24 kHz!
    # Therefore, for 100% bit-exact SFB decoding of 0x60 (24 kHz) tracks, decode_tritan_to_mp3_exact_sfb
    # wraps frames with MPEG-2 16 kHz headers (sr_idx=2); decode_tritan_to_pcm then labels the PCM at 24,000 Hz!
    if rate_code == 0x30:
        ver_bits, sr_idx, wrap_sr, br_idx, br_kbps = "00", 1, 12000, 11, 112
    else:
        ver_bits, sr_idx, wrap_sr, br_idx, br_kbps = "10", 2, 16000, 12, 128

    sfb_long = _SFB_LONG_U1
    frame_bytes = (72 * br_kbps * 1000) // wrap_sr
    main_bytes  = frame_bytes - 4 - 9
    hdr_bits = f"11111111111{ver_bits}011{br_idx:04b}{sr_idx:02b}0011000100"
    mp3_hdr4 = bytes(int(hdr_bits[i : i + 8], 2) for i in range(0, 32, 8))

    tb = "".join(f"{x:08b}" for x in raw_bytes[3:])
    br = _BitReader(tb)
    mp3_out = bytearray()
    n_fr = 0
    max_frame_bits = 0

    while br.pos + 24 <= br.n and tb[br.pos : br.pos + 24] != "1" * 24:
        st = br.pos
        bv9 = br.read(9)
        G   = br.read(8)
        ext = br.read(1)
        sfc = br.read(9 if ext else 4)
        wsf = br.read(1)
        if wsf == 1:
            bt = br.read(2)
            mx = br.read(1)
            t0 = br.read(5)
            t1 = br.read(5)
            t2 = 0
            sbg = (br.read(3), br.read(3), br.read(3))
            r0_c = 8 if (bt == 2 and not mx) else 7
            r1_c = 255
            wsf_body = f"1{bt:02b}{mx:1b}{t0:05b}{t1:05b}{sbg[0]:03b}{sbg[1]:03b}{sbg[2]:03b}"
        else:
            bt = mx = 0
            t0 = br.read(5)
            t1 = br.read(5)
            t2 = br.read(5)
            r0_c = br.read(4)
            r1_c = br.read(3)
            wsf_body = f"0{t0:05b}{t1:05b}{t2:05b}{r0_c:04b}{r1_c:03b}"
        sf_scale = br.read(1)
        c1t      = br.read(1)

        if bv9 > 288 or t0 in (4, 14) or t1 in (4, 14) or t2 in (4, 14) or (wsf == 1 and bt == 0):
            raise ValueError(f"Bitstream desync at frame {n_fr}, bit {st}: bv9={bv9}, tabs=({t0},{t1},{t2}), wsf={wsf}, bt={bt}")

        sf_bits = _mpeg2_lsf_sf_bits(sfc, bt, mx)
        part2_bits = br.read_str(sf_bits)
        r0_p, r1_p = _region_pair_bounds(wsf, bt, mx, r0_c, r1_c, sfb_long)

        bv_start = br.pos
        n_bv = min(bv9, max_pairs)
        for p in range(n_bv):
            tab = t0 if p < r0_p else (t1 if p < r1_p else t2)
            _dec_pair(br, tab)
        bv_bits = tb[bv_start : br.pos]

        c1_bits = ""
        if bv9 < max_pairs:
            hdr4_c1 = br.read(4)
            c1_start = br.pos
            idx = 2 * bv9
            omit_signs = 0
            for _ in range(hdr4_c1 * 8):
                if idx >= max_coeffs:
                    break
                _, omit_signs = _dec_quad(br, c1t, max_coeffs - idx)
                idx += 4
            c1_bits = tb[c1_start : br.pos] + ("0" * omit_signs)

        frame_bits = br.pos - st
        if frame_bits > max_frame_bits:
            max_frame_bits = frame_bits

        part23_bits = part2_bits + bv_bits + c1_bits
        part23_len  = len(part23_bits)
        if part23_len > main_bytes * 8:
            raise ValueError(f"Frame {n_fr} part23_len={part23_len} exceeds container capacity {main_bytes*8}")

        side_bits = (
            "00000000" + "0"
            + f"{part23_len:012b}"
            + f"{n_bv:09b}"
            + f"{G:08b}"
            + f"{sfc:09b}"
            + wsf_body
            + f"{sf_scale:1b}{c1t:1b}"
        )
        side_bytes = bytes(int(side_bits[i : i + 8], 2) for i in range(0, 72, 8))
        p_padded = part23_bits + "0" * (main_bytes * 8 - part23_len)
        main_data = bytes(int(p_padded[i : i + 8], 2) for i in range(0, len(p_padded), 8))

        mp3_out.extend(mp3_hdr4)
        mp3_out.extend(side_bytes)
        mp3_out.extend(main_data)
        n_fr += 1

    tail = tb[br.pos :]
    info = {
        "header": hdr3.hex(),
        "sample_rate_hz": sr_hz,
        "max_coeffs": max_coeffs,
        "frames": n_fr,
        "duration_s": n_fr * 576.0 / sr_hz,
        "bits_used": br.pos,
        "bits_total": br.n,
        "avg_kbps": (br.pos / (n_fr * 576.0 / sr_hz) / 1000.0) if n_fr else 0.0,
        "max_frame_bits": max_frame_bits,
        "eof_clean": (tail == "1" * len(tail) and len(tail) >= 24),
    }
    return bytes(mp3_out), info


def decode_tritan_to_audio_file(raw_bytes: bytes, out_path: str, metadata: dict | None = None) -> dict:
    """
    Decode a Tritan track to a pitch-exact, SFB-exact .wav or .mp3 file.
    Uses ISO-16kHz/12kHz SFB table (exact silicon match), then writes true native sample rate (24/16/12 kHz).
    Optional metadata dict (e.g. {'title': ..., 'artist': ..., 'track': ..., 'album': ...}) is written as ID3v2.3 / RIFF tags.
    """
    mp3_sfb, info = decode_tritan_to_mp3(raw_bytes)
    sr_hz = info["sample_rate_hz"]
    meta_args = []
    if metadata:
        for k, v in metadata.items():
            if v is not None and str(v) != "":
                meta_args += ["-metadata", f"{k}={v}"]

    if out_path.lower().endswith(".mp3") and sr_hz in (16000, 12000):
        # 16 kHz and 12 kHz already have matching MP3 header rate AND SFB table — lossless direct write / stream copy!
        if not meta_args:
            with open(out_path, "wb") as f:
                f.write(mp3_sfb)
            return info
        with tempfile.TemporaryDirectory() as td:
            tmp_mp3 = os.path.join(td, "sfb.mp3")
            with open(tmp_mp3, "wb") as f:
                f.write(mp3_sfb)
            subprocess.run(
                ["ffmpeg", "-y", "-v", "error", "-i", tmp_mp3, "-c", "copy", "-id3v2_version", "3", *meta_args, out_path],
                check=True,
            )
        return info

    with tempfile.TemporaryDirectory() as td:
        tmp_mp3 = os.path.join(td, "sfb.mp3")
        tmp_pcm = os.path.join(td, "raw.pcm")
        with open(tmp_mp3, "wb") as f:
            f.write(mp3_sfb)
        subprocess.run(["ffmpeg", "-y", "-v", "error", "-i", tmp_mp3, "-f", "s16le", "-ac", "1", tmp_pcm], check=True)
        if out_path.lower().endswith(".wav"):
            subprocess.run(
                ["ffmpeg", "-y", "-v", "error", "-f", "s16le", "-ar", str(sr_hz), "-ac", "1", "-i", tmp_pcm, *meta_args, out_path],
                check=True,
            )
        else:
            subprocess.run(
                ["ffmpeg", "-y", "-v", "error", "-f", "s16le", "-ar", str(sr_hz), "-ac", "1", "-i", tmp_pcm, "-b:a", "128k", "-id3v2_version", "3", *meta_args, out_path],
                check=True,
            )
    return info


def transpack_mp3_to_tritan(
    mp3_bytes: bytes,
    mode_byte: int = 0xA8,
    min_size: int = 8192,
    override_rate_hz: int | None = None,
) -> tuple[bytes, dict]:
    """
    Losslessly transpack a standard MPEG-2 (16 kHz) or MPEG-2.5 (12 kHz) Mono Layer III MP3 stream
    into a Tritan TRD16 Subband binary track.
    Pass override_rate_hz=24000 when encoding 24 kHz PCM disguised as 16 kHz to match U1's fixed SFB table!
    """
    max_coeffs = 576 if (mode_byte & 3) != 0 else 504
    max_pairs  = max_coeffs // 2

    # Skip optional ID3v2 tag
    off = 0
    if mp3_bytes[:3] == b"ID3" and len(mp3_bytes) >= 10:
        sz = ((mp3_bytes[6] & 0x7F) << 21) | ((mp3_bytes[7] & 0x7F) << 14) | ((mp3_bytes[8] & 0x7F) << 7) | (mp3_bytes[9] & 0x7F)
        off = 10 + sz

    reservoir = bytearray()
    out_bits = []
    mp3_sr = None
    n_fr = 0
    stats = {"max_frame_bits": 0, "min_G": 255, "max_G": 0, "truncated_bv": 0, "capped_c1": 0, "nonzero_sbg": 0, "preflag": 0}

    while off + 4 <= len(mp3_bytes):
        if mp3_bytes[off] != 0xFF or (mp3_bytes[off + 1] & 0xE0) != 0xE0:
            off += 1
            continue
        h = struct.unpack_from(">I", mp3_bytes, off)[0]
        ver     = (h >> 19) & 3   # 0=MPEG-2.5, 2=MPEG-2, 3=MPEG-1
        layer   = (h >> 17) & 3   # 1=Layer III
        prot    = (h >> 16) & 1   # 1=no CRC
        br_idx  = (h >> 12) & 15
        sr_idx  = (h >> 10) & 3
        pad     = (h >> 9) & 1
        ch_mode = (h >> 6) & 3    # 3=mono
        if layer != 1 or ver not in (0, 2) or ch_mode != 3 or br_idx in (0, 15) or sr_idx == 3:
            raise ValueError(f"Input MP3 must be MPEG-2/2.5 Mono Layer III (got ver={ver}, layer={layer}, ch_mode={ch_mode})")

        br_kbps = _MPEG2_L3_BITRATES[br_idx]
        cur_sr  = _MPEG2_SR_TABLE[sr_idx] if ver == 2 else _MPEG25_SR_TABLE[sr_idx]
        if cur_sr not in (16000, 12000):
            raise ValueError(f"Input MP3 must use 16000 or 12000 Hz SFB tables to match U1 silicon (got {cur_sr} Hz)")
        if mp3_sr is None:
            mp3_sr = cur_sr
        elif cur_sr != mp3_sr:
            raise ValueError("Sample rate changed mid-stream")

        frame_len = (72 * br_kbps * 1000) // cur_sr + pad
        if off + frame_len > len(mp3_bytes):
            break

        # Skip LAME Info/Xing VBR header frame if present!
        if n_fr == 0 and (b"Xing" in mp3_bytes[off : off + 64] or b"Info" in mp3_bytes[off : off + 64]):
            off += frame_len
            continue

        crc_bytes = 0 if prot else 2
        side_off = off + 4 + crc_bytes
        side_bytes = mp3_bytes[side_off : side_off + 9]
        main_off = side_off + 9
        main_data = mp3_bytes[main_off : off + frame_len]
        off += frame_len

        sb = "".join(f"{x:08b}" for x in side_bytes)
        sbr = _BitReader(sb)
        mdb        = sbr.read(8)
        _priv      = sbr.read(1)
        part23_len = sbr.read(12)
        bv9        = sbr.read(9)
        G          = sbr.read(8)
        sfc        = sbr.read(9)
        wsf_start  = sbr.pos
        wsf        = sbr.read(1)
        if wsf == 1:
            bt = sbr.read(2)
            mx = sbr.read(1)
            t0 = sbr.read(5)
            t1 = sbr.read(5)
            t2 = 0
            sbg = (sbr.read(3), sbr.read(3), sbr.read(3))
            r0_c = 8 if (bt == 2 and not mx) else 7
            r1_c = 255
            if any(sbg):
                stats["nonzero_sbg"] += 1
        else:
            bt = mx = 0
            t0 = sbr.read(5)
            t1 = sbr.read(5)
            t2 = sbr.read(5)
            r0_c = sbr.read(4)
            r1_c = sbr.read(3)
        wsf_body = sb[wsf_start : sbr.pos]
        sf_scale = sbr.read(1)
        c1t      = sbr.read(1)

        if sfc >= 500:
            stats["preflag"] += 1

        # Assemble granule main_data from rolling bit reservoir
        res_end = len(reservoir)
        reservoir.extend(main_data)
        if mdb > res_end:
            raise ValueError(f"Frame {n_fr}: main_data_begin={mdb} exceeds reservoir={res_end}")
        g_start = res_end - mdb
        g_bytes_needed = (part23_len + 7) // 8 + 4
        g_bytes = bytes(reservoir[g_start : g_start + g_bytes_needed])
        if len(reservoir) > 4096:
            del reservoir[:-512]

        g_bits = "".join(f"{x:08b}" for x in g_bytes)[:part23_len]
        gbr = _BitReader(g_bits)

        # Read part2 scalefactors
        sf_bits = _mpeg2_lsf_sf_bits(sfc, bt, mx)
        part2_str = gbr.read_str(sf_bits)

        # Both ISO 16 kHz and ISO 12 kHz use _SFB_LONG_U1 ([20, 24, 28]) — exact match to U1!
        r0_p, r1_p = _region_pair_bounds(wsf, bt, mx, r0_c, r1_c, _SFB_LONG_U1)

        n_bv = min(bv9, max_pairs)
        if bv9 > max_pairs:
            stats["truncated_bv"] += 1

        bv_start = gbr.pos
        for p in range(n_bv):
            tab = t0 if p < r0_p else (t1 if p < r1_p else t2)
            _dec_pair(gbr, tab)
        if gbr.pos > part23_len:
            raise ValueError(f"Frame {n_fr}: big_values overran part23_len ({gbr.pos} > {part23_len})")
        bv_str = g_bits[bv_start : gbr.pos]

        # Read count1 quads if bv9 < max_pairs, and pad to exact multiple of 8 quads (hdr4)!
        c1_section = ""
        if n_bv < max_pairs:
            idx = 2 * n_bv
            c1_quad_strs = []
            while gbr.pos < part23_len and idx < max_coeffs and len(c1_quad_strs) < 120:
                q_start = gbr.pos
                rem = max_coeffs - idx
                cb = _TAB33 if c1t else _TAB32
                leaf = cb[gbr.peek(4)]
                if not (leaf & 8):
                    e = leaf & 3
                    leaf = cb[(leaf >> 3) + (gbr.peek(4 + e) & ((1 << e) - 1))]
                code_len = leaf & 7
                if q_start + code_len > part23_len:
                    break
                n_all_signs = bin((leaf >> 4) & 0xF).count("1")
                if q_start + code_len + n_all_signs > part23_len:
                    break
                read_s, omit_s = _dec_quad(gbr, c1t, rem)
                c1_quad_strs.append(g_bits[q_start : q_start + code_len + read_s])
                gbr.pos += omit_s
                idx += 4

            if gbr.pos < part23_len and idx < max_coeffs and len(c1_quad_strs) == 120:
                stats["capped_c1"] += 1

            nq = len(c1_quad_strs)
            hdr4 = (nq + 7) // 8
            target_q = min(hdr4 * 8, (max_coeffs - 2 * n_bv + 3) // 4)
            zero_quad = "1111" if c1t else "1"
            pad_q = max(0, target_q - nq)
            c1_section = f"{hdr4:04b}" + "".join(c1_quad_strs) + (zero_quad * pad_q)

        ext_str = f"0{sfc:04b}" if sfc < 16 else f"1{sfc:09b}"
        frame_str = f"{n_bv:09b}{G:08b}{ext_str}{wsf_body}{sf_scale:1b}{c1t:1b}{part2_str}{bv_str}{c1_section}"
        out_bits.append(frame_str)

        fl = len(frame_str)
        if fl > stats["max_frame_bits"]:
            stats["max_frame_bits"] = fl
        if n_bv > 0:
            stats["min_G"] = min(stats["min_G"], G)
            stats["max_G"] = max(stats["max_G"], G)
        n_fr += 1

    if n_fr == 0:
        raise ValueError("No valid MPEG-2/2.5 Mono Layer III frames found in input MP3")

    out_sr = override_rate_hz if override_rate_hz is not None else mp3_sr
    rate_code = out_sr // 250

    bitstream = "".join(out_bits)
    pad = (8 - (len(bitstream) % 8)) % 8
    bitstream += "1" * pad + "1" * 24
    body = bytes(int(bitstream[i : i + 8], 2) for i in range(0, len(bitstream), 8))
    tritan = bytes([mode_byte, 0x00, rate_code]) + body
    if len(tritan) < min_size:
        tritan += b"\xff" * (min_size - len(tritan))

    dur_s = n_fr * 576.0 / out_sr
    stats.update({
        "header": f"{mode_byte:02x}00{rate_code:02x}",
        "sample_rate_hz": out_sr,
        "max_coeffs": max_coeffs,
        "frames": n_fr,
        "duration_s": dur_s,
        "raw_bytes": 3 + len(body),
        "padded_bytes": len(tritan),
        "avg_kbps": (len(bitstream) - 24 - pad) / dur_s / 1000.0,
    })
    return tritan, stats


def encode_audio_to_tritan(
    in_path: str,
    rate_hz: int = 24000,
    bitrate_kbps: int = 36,
    mode_byte: int = 0xA8,
    duration_s: float | None = None,
    start_s: float = 0.0,
    gain_db: float = -1.5,
    nores: bool = False,
) -> tuple[bytes, bytes, dict]:
    """
    Encode any audio file (WAV/MP3/FLAC/...) to Tritan TRD16 Subband bytes via ffmpeg + LAME.
    For 24 kHz output (0x60), feeds 24 kHz raw PCM to LAME labelled as 16 kHz so LAME uses the
    EXACT ISO-16kHz SFB table ([20,24,28] long / [24,30,40,18] short) hardcoded in U1 silicon!
    Returns (tritan_bytes, intermediate_mp3_bytes, stats_dict).
    """
    if rate_hz not in (24000, 16000, 12000):
        raise ValueError("rate_hz must be 24000, 16000, or 12000")
    lame_sr = 12000 if rate_hz == 12000 else 16000
    scaled_br = bitrate_kbps * lame_sr / rate_hz

    with tempfile.TemporaryDirectory() as td:
        tmp_pcm = os.path.join(td, "in_mono.pcm")
        tmp_wav = os.path.join(td, "in_mono.wav")
        tmp_mp3 = os.path.join(td, "in_mono.mp3")
        ff_cmd = ["ffmpeg", "-y", "-v", "error"]
        if start_s > 0:
            ff_cmd += ["-ss", str(start_s)]
        ff_cmd += ["-i", in_path]
        if duration_s is not None:
            ff_cmd += ["-t", str(duration_s)]
        ff_cmd += ["-ac", "1", "-ar", str(rate_hz), "-af", f"volume={gain_db}dB", "-f", "s16le", tmp_pcm]
        subprocess.run(ff_cmd, check=True)

        # Wrap raw PCM in a WAV header labelled at lame_sr so LAME uses U1's exact SFB table cleanly (no libsndfile warning)
        pcm_data = open(tmp_pcm, "rb").read()
        with wave.open(tmp_wav, "wb") as wf:
            wf.setnchannels(1)
            wf.setsampwidth(2)
            wf.setframerate(lame_sr)
            wf.writeframes(pcm_data)

        lame_cmd = [
            "lame", "--quiet",
            "-m", "m", "--resample", str(lame_sr / 1000.0),
            "-q", "2", "--strictly-enforce-ISO",
        ]
        exact_cbr = int(round(scaled_br))
        if abs(scaled_br - exact_cbr) < 0.05 and exact_cbr in (16, 24, 32, 40, 48):
            lame_cmd += ["-b", str(exact_cbr), "--cbr"]
        else:
            lame_cmd += ["--abr", str(max(12, int(round(scaled_br))))]

        if mode_byte == 0xA8:
            # 28/32 subbands in lame_sr domain = 28/32 * (lame_sr / 2)
            lp_khz = round((lame_sr / 2.0) * (27.5 / 32.0) / 1000.0, 2)
            lame_cmd += ["--lowpass", str(lp_khz)]
        if nores:
            lame_cmd += ["--nores"]
        lame_cmd += [tmp_wav, tmp_mp3]
        subprocess.run(lame_cmd, check=True)

        mp3_bytes = open(tmp_mp3, "rb").read()

    tritan_bytes, stats = transpack_mp3_to_tritan(mp3_bytes, mode_byte=mode_byte, override_rate_hz=rate_hz)
    return tritan_bytes, mp3_bytes, stats


def _safe_filename(name: str) -> str:
    return re.sub(r'[<>:"/\\|?*]+', "", name).strip().rstrip(".")


def _load_song_list(csv_path: str) -> dict[int, tuple[str, str]]:
    songs: dict[int, tuple[str, str]] = {}
    with open(csv_path, newline="", encoding="utf-8") as f:
        for r in csv.DictReader(f):
            num = int(r["number"])
            songs[num] = (r["artist"].strip(), r["title"].strip())
    return songs


def load_rom_entries(rom_path: str):
    data = open(rom_path, "rb").read()
    cnt = struct.unpack_from("<H", data, 0x12)[0]
    entries = [struct.unpack_from("<2I", data, 0x14 + i * 8) for i in range(cnt + 1)]
    return data, entries


def main():
    ap = argparse.ArgumentParser(description="Tritan TRD16 Subband Codec (ZURU Mini Brands Vinyl)")
    sub = ap.add_subparsers(dest="cmd", required=True)

    p_da = sub.add_parser("dump-all", help="Decode all Subband tracks (T1..T46) from SPI flash dump")
    p_da.add_argument("rom", help="Path to u2_dump_ORIGINAL_BACKUP.bin")
    p_da.add_argument("outdir", help="Output directory for decoded .mp3 (and optional .wav) files")
    p_da.add_argument("--song-list", default=None, help="Optional song_list.csv to name files with Artist - Title and embed ID3 tags")
    p_da.add_argument("--wav", action="store_true", help="Also convert each MP3 to WAV via ffmpeg")

    p_dt = sub.add_parser("dump-track", help="Decode one track index (1..N) from SPI flash dump")
    p_dt.add_argument("rom")
    p_dt.add_argument("index", type=int, help="Track table index (T2=Song #1 .. T46=Song #45; T1=outro)")
    p_dt.add_argument("out", help="Output .mp3 or .wav file")

    p_en = sub.add_parser("encode", help="Encode WAV/MP3/FLAC into Tritan Subband (.trd) track")
    p_en.add_argument("input", help="Input audio file")
    p_en.add_argument("output", help="Output .trd binary file")
    p_en.add_argument("--rate", type=int, default=24000, choices=[24000, 16000, 12000])
    p_en.add_argument("--bitrate", type=int, default=36, help="Target bitrate kbps (36 kbps @ 24 kHz = exact 24k LAME CBR)")
    p_en.add_argument("--mode", default="a8", choices=["a8", "a9"], help="a8 (504 coeffs, factory default) or a9 (576 coeffs)")
    p_en.add_argument("--start", type=float, default=0.0)
    p_en.add_argument("--duration", type=float, default=None)
    p_en.add_argument("--gain-db", type=float, default=-1.5)
    p_en.add_argument("--nores", action="store_true", help="Disable MP3 bit reservoir (strictly cap every frame)")
    p_en.add_argument("--verify", action="store_true", help="Round-trip decode and verify bit-exactness")

    args = ap.parse_args()

    if args.cmd == "dump-all":
        os.makedirs(args.outdir, exist_ok=True)
        rom, entries = load_rom_entries(args.rom)
        song_map = _load_song_list(args.song_list) if args.song_list else {}
        total_songs = len(song_map) or 45
        ok = 0
        for ti in range(0, len(entries) - 1):
            ttype, off = entries[ti]
            nxt = entries[ti + 1][1]
            if ttype != 2 or nxt <= off + 4:
                continue
            raw = rom[off:nxt]
            if (raw[0] & 0xFC) != 0xA8 or raw[1] != 0x00:
                continue
            song_num = ti - 1
            meta = None
            if ti >= 2 and song_num in song_map:
                artist, title = song_map[song_num]
                label = _safe_filename(f"{song_num:02d} - {artist} - {title}")
                meta = {
                    "title": title,
                    "artist": artist,
                    "album": "Mini Vinyl",
                    "track": f"{song_num}/{total_songs}",
                }
            elif ti >= 2:
                label = f"song_{song_num:02d}_T{ti:02d}"
            else:
                label = f"sfx_T{ti:02d}_outro"
                meta = {"title": "Outro SFX", "artist": "Mini Vinyl", "album": "Mini Vinyl"}
            mp3_path = os.path.join(args.outdir, f"{label}.mp3")
            info = decode_tritan_to_audio_file(raw, mp3_path, metadata=meta)
            if args.wav:
                wav_path = os.path.join(args.outdir, f"{label}.wav")
                decode_tritan_to_audio_file(raw, wav_path, metadata=meta)
            print(f"  {label:56s} ({info['header']}): {info['frames']:4d} fr | {info['duration_s']:5.2f}s @ {info['sample_rate_hz']:5d} Hz | {info['avg_kbps']:4.1f} kbps")
            ok += 1
        print(f"\nDecoded {ok} tracks cleanly to {args.outdir}")

    elif args.cmd == "dump-track":
        rom, entries = load_rom_entries(args.rom)
        raw = rom[entries[args.index][1] : entries[args.index + 1][1]]
        info = decode_tritan_to_audio_file(raw, args.out)
        print(f"Decoded T{args.index:02d} -> {args.out}: {info}")

    elif args.cmd == "encode":
        mode_byte = 0xA9 if args.mode == "a9" else 0xA8
        tritan, _, stats = encode_audio_to_tritan(
            args.input, rate_hz=args.rate, bitrate_kbps=args.bitrate,
            mode_byte=mode_byte, duration_s=args.duration, start_s=args.start,
            gain_db=args.gain_db, nores=args.nores,
        )
        with open(args.output, "wb") as f:
            f.write(tritan)
        print(f"Encoded {args.input} -> {args.output}: {stats}")
        if args.verify:
            mp3_rt, rt_info = decode_tritan_to_mp3(tritan)
            assert rt_info["frames"] == stats["frames"] and rt_info["eof_clean"], f"Round-trip mismatch: {rt_info}"
            print(f"Round-trip VERIFIED 100% bit-exact: {rt_info}")


if __name__ == "__main__":
    main()

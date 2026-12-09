// Example data and queries for the Database workspace, and the cheat sheets beside each tab.

const SCHOOL = `-- A small school. Run it, then look at Tables for the schema.
CREATE TABLE department (
  id   INT PRIMARY KEY,
  name VARCHAR(40) NOT NULL UNIQUE
);
CREATE TABLE teacher (
  id        INT PRIMARY KEY,
  name      VARCHAR(40) NOT NULL,
  dept_id   INT REFERENCES department(id),
  mentor_id INT REFERENCES teacher(id),
  salary    INT CHECK (salary > 0)
);
CREATE TABLE course (
  id         INT PRIMARY KEY,
  title      VARCHAR(60) NOT NULL,
  credits    INT CHECK (credits BETWEEN 1 AND 10),
  teacher_id INT REFERENCES teacher(id)
);
CREATE TABLE student (
  id   INT PRIMARY KEY,
  name VARCHAR(40) NOT NULL,
  year INT,
  city VARCHAR(30)
);
CREATE TABLE enrollment (
  student_id INT REFERENCES student(id) ON DELETE CASCADE,
  course_id  INT REFERENCES course(id),
  grade      CHAR(1),
  PRIMARY KEY (student_id, course_id)
);
CREATE INDEX enrollment_course ON enrollment(course_id);

INSERT INTO department VALUES (1, 'Computer Science'), (2, 'Mathematics'), (3, 'Physics');
INSERT INTO teacher VALUES
  (1, 'Novak', 1, NULL, 52000), (2, 'Svobodova', 1, 1, 48000), (3, 'Dvorak', 2, 1, 45000),
  (4, 'Cerna', 2, 3, 41000), (5, 'Prochazka', 3, NULL, 50000);
INSERT INTO course VALUES
  (1, 'Databases', 6, 1), (2, 'Algorithms', 5, 2), (3, 'Linear Algebra', 6, 3),
  (4, 'Statistics', 4, 4), (5, 'Mechanics', 5, 5), (6, 'Data Science', 4, 2);
INSERT INTO student VALUES
  (1, 'Ana', 1, 'Prague'), (2, 'Ben', 2, 'Brno'), (3, 'Cyril', 2, 'Prague'), (4, 'Dana', 3, 'Ostrava'),
  (5, 'Emil', 1, 'Brno'), (6, 'Fiona', 3, 'Prague'), (7, 'Gustav', 2, NULL);
INSERT INTO enrollment VALUES
  (1, 1, 'A'), (1, 2, 'B'), (1, 3, 'A'), (2, 1, 'C'), (2, 4, 'B'), (3, 1, 'B'), (3, 2, 'A'),
  (3, 6, 'A'), (4, 3, 'E'), (4, 5, 'D'), (5, 2, NULL), (6, 1, 'A'), (6, 2, 'A'), (6, 3, 'B'),
  (6, 4, 'C'), (6, 5, 'A'), (6, 6, 'B');`;

export const SQL_EXAMPLES = [
  { name: 'Filter and sort', d: 'WHERE, ORDER BY, LIKE', q: `SELECT name, year, city
FROM student
WHERE year >= 2 AND city LIKE 'P%'
ORDER BY year DESC, name;` },
  { name: 'Join three tables', d: 'who takes what, with grades', q: `SELECT s.name AS student, c.title, e.grade
FROM student s
JOIN enrollment e ON e.student_id = s.id
JOIN course c ON c.id = e.course_id
WHERE c.credits >= 5
ORDER BY s.name, c.title;` },
  { name: 'Group and count', d: 'GROUP BY, HAVING, aggregates', q: `SELECT c.title, COUNT(*) AS students,
       SUM(CASE WHEN e.grade = 'A' THEN 1 ELSE 0 END) AS a_grades
FROM course c JOIN enrollment e ON e.course_id = c.id
GROUP BY c.title
HAVING COUNT(*) >= 3
ORDER BY students DESC;` },
  { name: 'Outer join', d: 'students with no courses too', q: `SELECT s.name, COUNT(e.course_id) AS courses
FROM student s LEFT JOIN enrollment e ON e.student_id = s.id
GROUP BY s.name
ORDER BY courses, s.name;` },
  { name: 'Subqueries', d: 'IN, scalar, correlated', q: `-- teachers who earn more than their department's average
SELECT t.name, t.salary
FROM teacher t
WHERE t.salary > (SELECT AVG(x.salary) FROM teacher x WHERE x.dept_id = t.dept_id);

-- students in a course taught by Novak
SELECT name FROM student
WHERE id IN (SELECT e.student_id FROM enrollment e JOIN course c ON c.id = e.course_id
             JOIN teacher t ON t.id = c.teacher_id WHERE t.name = 'Novak');` },
  { name: 'Division (NOT EXISTS)', d: 'students taking every 6-credit course', q: `SELECT s.name
FROM student s
WHERE NOT EXISTS (
  SELECT * FROM course c
  WHERE c.credits = 6
    AND NOT EXISTS (SELECT * FROM enrollment e
                    WHERE e.student_id = s.id AND e.course_id = c.id)
);` },
  { name: 'Set operations', d: 'UNION, INTERSECT, EXCEPT', q: `SELECT city FROM student WHERE year = 1
UNION
SELECT city FROM student WHERE year = 3;

SELECT student_id FROM enrollment WHERE course_id = 1
INTERSECT
SELECT student_id FROM enrollment WHERE course_id = 2;

SELECT id FROM student
EXCEPT
SELECT student_id FROM enrollment;` },
  { name: 'Recursive query', d: 'WITH RECURSIVE: the mentor chain', q: `WITH RECURSIVE chain (id, name, level) AS (
  SELECT id, name, 0 FROM teacher WHERE mentor_id IS NULL
  UNION ALL
  SELECT t.id, t.name, c.level + 1
  FROM teacher t JOIN chain c ON t.mentor_id = c.id
)
SELECT * FROM chain ORDER BY level, name;` },
  { name: 'Views and changes', d: 'CREATE VIEW, UPDATE, DELETE cascade', q: `CREATE VIEW busy AS
  SELECT student_id, COUNT(*) AS n FROM enrollment GROUP BY student_id;

UPDATE teacher SET salary = salary * 1.05 WHERE dept_id = 1;
DELETE FROM student WHERE id = 6;   -- ON DELETE CASCADE removes Fiona's enrollments

SELECT s.name, b.n FROM busy b JOIN student s ON s.id = b.student_id ORDER BY b.n DESC;` },
  { name: 'Constraint errors', d: 'what the checks catch', q: `INSERT INTO enrollment VALUES (1, 99, 'A');   -- course 99 does not exist` },
];
export const SQL_DEFAULT = { setup: SCHOOL, query: SQL_EXAMPLES[1].q };

export const SQL_CHEAT = [
  ['SELECT … FROM … WHERE …', 'SELECT name FROM student WHERE year = 2;'],
  ['JOIN … ON', 'SELECT * FROM a JOIN b ON b.a_id = a.id'],
  ['LEFT JOIN', 'LEFT JOIN enrollment e ON e.student_id = s.id'],
  ['GROUP BY / HAVING', 'GROUP BY city HAVING COUNT(*) > 1'],
  ['ORDER BY / LIMIT', 'ORDER BY name DESC LIMIT 5'],
  ['IN (subquery)', 'WHERE id IN (SELECT student_id FROM enrollment)'],
  ['EXISTS', 'WHERE EXISTS (SELECT 1 FROM enrollment e WHERE e.student_id = s.id)'],
  ['CASE', "CASE WHEN grade = 'A' THEN 1 ELSE 0 END"],
  ['WITH', 'WITH t AS (SELECT …) SELECT * FROM t'],
  ['UNION / INTERSECT / EXCEPT', 'SELECT … UNION SELECT …'],
  ['CREATE TABLE', 'CREATE TABLE t (id INT PRIMARY KEY, name VARCHAR(20) NOT NULL, other_id INT REFERENCES other(id));'],
  ['INSERT', "INSERT INTO t VALUES (1, 'x', NULL);"],
  ['UPDATE / DELETE', 'UPDATE t SET name = \'y\' WHERE id = 1;'],
  ['EXPLAIN', 'EXPLAIN SELECT …'],
];

/* ---------------- cost ---------------- */
const UNI_STATS = `-- Statistics, one block = 4 KB. Change any number and the plan follows.
block 4096
memory 22
count time        -- or: count transfers
seek 4
transfer 0.1

table student rows 10000 width 200
  id      distinct 10000 key index btree clustered height 3
  dept_id distinct 50 min 1 max 50 index btree height 2
  year    distinct 5 min 1 max 5

table takes rows 400000 width 40
  student_id distinct 10000 index btree height 4
  course_id  distinct 1000
  grade      distinct 6

table course rows 1000 width 100
  id      distinct 1000 key index hash
  dept_id distinct 50
  credits distinct 10 min 1 max 10`;
export const COST_EXAMPLES = [
  { name: 'Three-table join', d: 'join order and algorithms', q: `SELECT s.id, c.id
FROM course c, takes t, student s
WHERE s.id = t.student_id AND t.course_id = c.id AND s.year = 2` },
  { name: 'Index lookup', d: 'equality on a key', q: `SELECT * FROM student WHERE id = 1234` },
  { name: 'Range selection', d: 'index or full scan?', q: `SELECT * FROM student WHERE dept_id < 5` },
  { name: 'Group and sort', d: 'external sort', q: `SELECT t.course_id, COUNT(*)
FROM takes t
GROUP BY t.course_id
ORDER BY t.course_id` },
  { name: 'Two-table join', d: 'compare every algorithm', q: `SELECT * FROM student s JOIN takes t ON s.id = t.student_id` },
];
export const COST_DEFAULT = { stats: UNI_STATS, query: COST_EXAMPLES[0].q, scale: 1000 };

/* ---------------- mongo ---------------- */
const SHOP = `{
  users: [
    { _id: 1, name: 'Ana', age: 24, city: 'Prague', tags: ['student', 'gamer'] },
    { _id: 2, name: 'Ben', age: 37, city: 'Brno', tags: ['admin'] },
    { _id: 3, name: 'Cyril', age: 31, city: 'Prague', tags: [] },
    { _id: 4, name: 'Dana', age: 45, city: 'Ostrava', tags: ['vip', 'admin'] },
    { _id: 5, name: 'Emil', age: 19, city: 'Brno', tags: ['student'] },
  ],
  products: [
    { _id: 'p1', name: 'Keyboard', price: 49, category: 'tech', stock: 12 },
    { _id: 'p2', name: 'Mouse', price: 19, category: 'tech', stock: 40 },
    { _id: 'p3', name: 'Desk', price: 230, category: 'home', stock: 3 },
    { _id: 'p4', name: 'Lamp', price: 35, category: 'home', stock: 0 },
  ],
  orders: [
    { _id: 101, user: 1, date: ISODate('2026-01-04'), items: [{ product: 'p1', qty: 1 }, { product: 'p2', qty: 2 }], status: 'shipped' },
    { _id: 102, user: 2, date: ISODate('2026-01-09'), items: [{ product: 'p3', qty: 1 }], status: 'shipped' },
    { _id: 103, user: 1, date: ISODate('2026-02-11'), items: [{ product: 'p4', qty: 3 }], status: 'new' },
    { _id: 104, user: 4, date: ISODate('2026-02-20'), items: [{ product: 'p2', qty: 1 }, { product: 'p4', qty: 1 }], status: 'cancelled' },
    { _id: 105, user: 3, date: ISODate('2026-03-02'), items: [{ product: 'p1', qty: 2 }], status: 'new' },
  ],
}`;
export const MONGO_EXAMPLES = [
  { name: 'Find', d: 'filters, projection, sort', q: `db.users.find({ age: { $gte: 25 }, city: 'Prague' })

db.users.find({ tags: 'admin' }, { name: 1, _id: 0 }).sort({ age: -1 })

db.users.find({ $or: [{ city: 'Brno' }, { tags: { $size: 0 } }] })

db.products.countDocuments({ stock: { $gt: 0 } })` },
  { name: 'Arrays and nested', d: '$elemMatch, dot paths', q: `db.orders.find({ 'items.product': 'p2' }, { user: 1, items: 1 })

db.orders.find({ items: { $elemMatch: { product: 'p4', qty: { $gte: 2 } } } })

db.users.distinct('city')` },
  { name: 'Update', d: '$set, $inc, $push, upsert', q: `db.products.updateOne({ _id: 'p4' }, { $inc: { stock: 10 } })
db.users.updateMany({ age: { $lt: 25 } }, { $push: { tags: 'young' } })
db.users.updateOne({ name: 'Zoe' }, { $set: { age: 28 } }, { upsert: true })
db.users.find({}, { name: 1, age: 1, tags: 1 })` },
  { name: 'Aggregate: group', d: '$match, $group, $sort', q: `db.users.aggregate([
  { $match: { age: { $gte: 20 } } },
  { $group: { _id: '$city', people: { $sum: 1 }, avgAge: { $avg: '$age' }, names: { $push: '$name' } } },
  { $sort: { people: -1, _id: 1 } }
])` },
  { name: 'Aggregate: join', d: '$unwind, $lookup, $project', q: `db.orders.aggregate([
  { $match: { status: { $ne: 'cancelled' } } },
  { $unwind: '$items' },
  { $lookup: { from: 'products', localField: 'items.product', foreignField: '_id', as: 'product' } },
  { $unwind: '$product' },
  { $group: { _id: '$user', spent: { $sum: { $multiply: ['$items.qty', '$product.price'] } } } },
  { $lookup: { from: 'users', localField: '_id', foreignField: '_id', as: 'user' } },
  { $project: { _id: 0, name: { $first: '$user.name' }, spent: 1 } },
  { $sort: { spent: -1 } }
])` },
  { name: 'Indexes and explain', d: 'COLLSCAN vs IXSCAN', q: `db.users.find({ age: { $gt: 30 } }).explain('executionStats')

db.users.createIndex({ age: 1 })

db.users.find({ age: { $gt: 30 } }).explain('executionStats')

db.users.find({ city: 'Brno' }).sort({ age: 1 }).explain()` },
];
export const MONGO_DEFAULT = { data: SHOP, query: MONGO_EXAMPLES[0].q };
export const MONGO_CHEAT = [
  ['find', 'db.users.find({ age: { $gt: 30 } }, { name: 1 })'],
  ['comparison', '{ field: { $gt: 1, $lte: 5 } }   $eq $ne $in $nin'],
  ['logic', '{ $or: [ {...}, {...} ] }   $and $nor $not'],
  ['arrays', "{ tags: 'x' }  { tags: { $all: ['a','b'] } }  { arr: { $size: 2 } }"],
  ['sort / limit', '.sort({ age: -1 }).limit(3).skip(1)'],
  ['insert', "db.users.insertOne({ name: 'Zoe', age: 28 })"],
  ['update', "db.users.updateMany({ city: 'Brno' }, { $set: { vip: true }, $inc: { age: 1 } })"],
  ['delete', "db.users.deleteMany({ age: { $lt: 18 } })"],
  ['aggregate', "db.orders.aggregate([ { $match: {...} }, { $group: { _id: '$user', n: { $sum: 1 } } } ])"],
  ['$lookup', "{ $lookup: { from: 'users', localField: 'user', foreignField: '_id', as: 'u' } }"],
  ['$unwind', "{ $unwind: '$items' }"],
  ['$project', "{ $project: { name: 1, total: { $multiply: ['$price', '$qty'] } } }"],
  ['index', 'db.users.createIndex({ age: 1 })'],
  ['explain', ".find({...}).explain('executionStats')"],
];

/* ---------------- cypher ---------------- */
const MOVIES = `// A small movie graph
CREATE (keanu:Person {name: 'Keanu Reeves', born: 1964}),
       (carrie:Person {name: 'Carrie-Anne Moss', born: 1967}),
       (laurence:Person {name: 'Laurence Fishburne', born: 1961}),
       (lana:Person {name: 'Lana Wachowski', born: 1965}),
       (tom:Person {name: 'Tom Hanks', born: 1956}),
       (meg:Person {name: 'Meg Ryan', born: 1961}),
       (nora:Person {name: 'Nora Ephron', born: 1941}),
       (matrix:Movie {title: 'The Matrix', released: 1999}),
       (reloaded:Movie {title: 'The Matrix Reloaded', released: 2003}),
       (sleepless:Movie {title: 'Sleepless in Seattle', released: 1993}),
       (mail:Movie {title: 'You\\'ve Got Mail', released: 1998}),
       (keanu)-[:ACTED_IN {role: 'Neo'}]->(matrix),
       (carrie)-[:ACTED_IN {role: 'Trinity'}]->(matrix),
       (laurence)-[:ACTED_IN {role: 'Morpheus'}]->(matrix),
       (keanu)-[:ACTED_IN {role: 'Neo'}]->(reloaded),
       (carrie)-[:ACTED_IN {role: 'Trinity'}]->(reloaded),
       (lana)-[:DIRECTED]->(matrix), (lana)-[:DIRECTED]->(reloaded),
       (tom)-[:ACTED_IN {role: 'Sam'}]->(sleepless),
       (meg)-[:ACTED_IN {role: 'Annie'}]->(sleepless),
       (tom)-[:ACTED_IN {role: 'Joe'}]->(mail),
       (meg)-[:ACTED_IN {role: 'Kathleen'}]->(mail),
       (nora)-[:DIRECTED]->(sleepless), (nora)-[:DIRECTED]->(mail),
       (keanu)-[:KNOWS]->(tom), (carrie)-[:KNOWS]->(laurence);`;
export const CYPHER_EXAMPLES = [
  { name: 'Match a pattern', d: 'who acted in The Matrix', q: `MATCH (p:Person)-[r:ACTED_IN]->(m:Movie {title: 'The Matrix'})
RETURN p.name, r.role
ORDER BY p.name` },
  { name: 'Co-actors', d: 'two hops, DISTINCT', q: `MATCH (keanu:Person {name: 'Keanu Reeves'})-[:ACTED_IN]->(m)<-[:ACTED_IN]-(co)
RETURN DISTINCT co.name AS coActor, collect(m.title) AS movies` },
  { name: 'Aggregate', d: 'count, collect, ORDER BY', q: `MATCH (p:Person)-[:ACTED_IN]->(m:Movie)
RETURN p.name AS actor, count(m) AS movies, collect(m.title) AS titles
ORDER BY movies DESC, actor
LIMIT 5` },
  { name: 'Paths', d: 'variable length, shortestPath', q: `MATCH p = shortestPath((a:Person {name: 'Carrie-Anne Moss'})-[*]-(b:Person {name: 'Meg Ryan'}))
RETURN [n IN nodes(p) | coalesce(n.name, n.title)] AS path, length(p) AS hops;

MATCH (a:Person {name: 'Keanu Reeves'})-[:KNOWS|ACTED_IN*1..2]-(x)
RETURN DISTINCT labels(x)[0] AS kind, coalesce(x.name, x.title) AS name` },
  { name: 'OPTIONAL MATCH, WITH', d: 'people with or without films', q: `MATCH (p:Person)
OPTIONAL MATCH (p)-[:DIRECTED]->(m:Movie)
WITH p, count(m) AS directed
WHERE p.born < 1965
RETURN p.name, p.born, directed
ORDER BY p.born` },
  { name: 'Recommend', d: 'friends-of-friends style', q: `// movies Keanu's acquaintances acted in, that he did not
MATCH (k:Person {name: 'Keanu Reeves'})-[:KNOWS]-(f)-[:ACTED_IN]->(m)
WHERE NOT (k)-[:ACTED_IN]->(m)
RETURN m.title, collect(f.name) AS via` },
  { name: 'Change the graph', d: 'CREATE, MERGE, SET, DELETE', q: `MATCH (keanu:Person {name: 'Keanu Reeves'})
CREATE (keanu)-[:ACTED_IN {role: 'John Wick'}]->(:Movie {title: 'John Wick', released: 2014});

MERGE (p:Person {name: 'Hugo Weaving'}) ON CREATE SET p.born = 1960;
MATCH (h:Person {name: 'Hugo Weaving'}), (m:Movie {title: 'The Matrix'})
MERGE (h)-[:ACTED_IN {role: 'Agent Smith'}]->(m);

MATCH (m:Movie) SET m.decade = m.released / 10 * 10
RETURN m.title, m.decade ORDER BY m.released` },
];
export const CYPHER_DEFAULT = { setup: MOVIES, query: CYPHER_EXAMPLES[0].q };
export const CYPHER_CHEAT = [
  ['MATCH', 'MATCH (p:Person)-[:ACTED_IN]->(m:Movie) RETURN p, m'],
  ['WHERE', "WHERE p.born > 1960 AND m.title STARTS WITH 'The'"],
  ['directions', '(a)-->(b)   (a)<--(b)   (a)--(b)'],
  ['variable length', '(a)-[:KNOWS*1..3]->(b)'],
  ['shortest path', 'MATCH p = shortestPath((a)-[*]-(b)) RETURN p'],
  ['aggregate', 'RETURN m.title, count(*) AS n, collect(p.name)'],
  ['WITH', 'WITH p, count(m) AS n WHERE n > 1'],
  ['OPTIONAL MATCH', 'OPTIONAL MATCH (p)-[:DIRECTED]->(m)'],
  ['UNWIND', 'UNWIND [1, 2, 3] AS x RETURN x'],
  ['CREATE', "CREATE (:Person {name: 'Ann'})-[:KNOWS]->(:Person {name: 'Bob'})"],
  ['MERGE', "MERGE (p:Person {name: 'Ann'}) ON CREATE SET p.new = true"],
  ['SET / REMOVE', 'SET p.age = 30, p:Actor   REMOVE p.age'],
  ['DELETE', 'MATCH (p {name: \'Ann\'}) DETACH DELETE p'],
  ['index', 'CREATE INDEX FOR (p:Person) ON (p.name)'],
];

/* ---------------- xml ---------------- */
const LIBRARY = `<?xml version="1.0" encoding="UTF-8"?>
<library>
  <book id="b1" year="1999" lang="en">
    <title>Database System Concepts</title>
    <author>Silberschatz</author>
    <author>Korth</author>
    <price currency="EUR">89</price>
    <tags><tag>sql</tag><tag>theory</tag></tags>
  </book>
  <book id="b2" year="2015" lang="en">
    <title>Graph Databases</title>
    <author>Robinson</author>
    <author>Webber</author>
    <price currency="EUR">35</price>
    <tags><tag>graph</tag><tag>neo4j</tag></tags>
  </book>
  <book id="b3" year="2010" lang="cs">
    <title>Databázové systémy</title>
    <author>Pokorný</author>
    <price currency="CZK">450</price>
    <tags><tag>sql</tag></tags>
  </book>
  <book id="b4" year="2019" lang="en">
    <title>MongoDB in Action</title>
    <author>Banker</author>
    <price currency="EUR">42</price>
    <tags><tag>nosql</tag><tag>documents</tag></tags>
  </book>
  <magazine id="m1" year="2024">
    <title>XML Journal</title>
  </magazine>
</library>`;
export const XML_EXAMPLES = [
  { name: 'Paths', d: '/, //, @, text()', q: `/library/book/title` },
  { name: 'Predicates', d: '[condition], [position]', q: `//book[price > 40 and @lang = 'en']/title/text()` },
  { name: 'Axes', d: 'parent, ancestor, sibling', q: `//tag[. = 'sql']/ancestor::book/@id` },
  { name: 'Functions', d: 'count, sum, contains', q: `count(//book[contains(title, 'Data')])` },
  { name: 'Position', d: 'last(), [2], following-sibling', q: `//book[last()]/preceding-sibling::book[1]/title` },
  { name: 'FLWOR', d: 'for, where, order by, return', q: `for $b in //book
where $b/price/@currency = 'EUR'
order by number($b/price) descending
return <book title="{$b/title}" price="{$b/price}"/>` },
  { name: 'Join and group', d: 'let, distinct-values', q: `for $t in distinct-values(//tag)
let $books := //book[tags/tag = $t]
order by count($books) descending, $t
return <tag name="{$t}" count="{count($books)}">{
  for $b in $books return <title>{$b/title/text()}</title>
}</tag>` },
  { name: 'Group by', d: 'XQuery 3: group by', q: `for $b in //book
group by $lang := $b/@lang
return <lang code="{$lang}" books="{count($b)}" avg-year="{avg($b/@year)}"/>` },
  { name: 'Quantifiers, if', d: 'some / every, if then else', q: `for $b in //book
return <book id="{$b/@id}">{
  if (some $a in $b/author satisfies starts-with($a, 'S')) then 'has an S author' else 'no S author'
}</book>` },
];
export const XML_DEFAULT = { doc: LIBRARY, query: XML_EXAMPLES[1].q };
export const XML_CHEAT = [
  ['/a/b', 'children b of the root a'], ['//b', 'every b anywhere'], ['@id', 'an attribute'], ['text()', 'text nodes'],
  ['*  node()', 'any element / any node'], ['[cond]', "//book[@lang='en']"], ['[n]  [last()]', 'by position'],
  ['..  parent::', 'up one level'], ['ancestor::  descendant::', 'axes'], ['following-sibling::', 'later siblings'],
  ['count() sum() avg()', 'aggregates'], ['contains() starts-with()', 'string tests'],
  ['for $x in … return …', 'FLWOR loop'], ['let $x := …', 'bind a value'], ['where … order by …', 'filter, sort'],
  ['<e a="{…}">{…}</e>', 'build XML'], ['distinct-values()', 'unique values'], ['some $x in … satisfies …', 'quantifier'],
];

/* ---------------- normalization ---------------- */
export const NORM_EXAMPLES = [
  { name: 'Textbook R(ABCDE)', d: 'keys, 3NF but not BCNF', t: `R(A, B, C, D, E)
A B -> C
C -> D
D -> A

check A B -> D
closure C` },
  { name: 'Students and teachers', d: 'names instead of letters', t: `Enrollment(Student, Course, Teacher, Room, Grade)
Student Course -> Teacher
Student Course -> Grade
Teacher -> Course
Teacher -> Room` },
  { name: 'Minimal cover', d: 'extraneous and redundant', t: `R(A, B, C, D)
A -> B C
B -> C
A -> B
A B -> C
A C -> D` },
  { name: 'Lossless or not?', d: 'test a decomposition', t: `R(A, B, C, D, E)
A -> C
B -> C
C -> D
D E -> C
C E -> A

decompose (A, D), (A, B), (B, E), (C, D, E), (A, E)` },
];
export const NORM_DEFAULT = { text: NORM_EXAMPLES[0].t };
export const NORM_CHEAT = [
  ['R(A, B, C)', 'the relation and its attributes'], ['A B -> C', 'a dependency (or AB -> C with one-letter names)'],
  ['check A -> D', 'is it implied?'], ['closure A B', 'show (AB)⁺ step by step'], ['decompose (A,B), (B,C)', 'lossless? dependencies kept?'],
];

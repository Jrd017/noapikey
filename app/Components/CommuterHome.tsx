import * as Location from 'expo-location';
import { collection, getDocs, onSnapshot, orderBy, query, where } from 'firebase/firestore';
import { getDistance } from 'geolib';
import React, { useEffect, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  Image,
  ScrollView,
  StatusBar,
  StyleSheet,
  Text,
  TouchableOpacity,
  View
} from 'react-native';
import MapView, { Marker, Polyline } from 'react-native-maps';
import { SafeAreaView } from 'react-native-safe-area-context';
import { db } from '../../firebase/firebaseConfig';

// Add your Google Maps API key here
const GOOGLE_MAPS_API_KEY = 'AIzaSyC6g_Ol7V-4katHGzm7TTgYXbOZqCcGgdE';

interface Route {
  id: string;
  name: string;
  color: string;
}

interface Station {
  id: string;
  name: string;
  coordinates: {
    latitude: number;
    longitude: number;
  };
  order: number;
  routeId: string;
}

interface Bus {
  id: string;
  currentLocation: {
    latitude: number;
    longitude: number;
  };
  nextStationId: string;
  routeId: string;
  isActive: boolean;
}

interface Coordinate {
  latitude: number;
  longitude: number;
}

export default function CommuterHome() {
  const mapRef = useRef<MapView>(null);

  const [selectedRoute, setSelectedRoute] = useState<Route | null>(null);
  const [routes, setRoutes] = useState<Route[]>([]);
  const [stations, setStations] = useState<Station[]>([]);
  const [activeBuses, setActiveBuses] = useState<Bus[]>([]);
  const [userLocation, setUserLocation] = useState<{ latitude: number; longitude: number } | null>(null);
  const [dropdownVisible, setDropdownVisible] = useState(false);
  const [loading, setLoading] = useState(false);
  const [userToStationRoute, setUserToStationRoute] = useState<Coordinate[] | null>(null);
  const [routeCache, setRouteCache] = useState<Map<string, Coordinate[]>>(new Map());
  const [apiCallCount, setApiCallCount] = useState(0);
  const [stationsRoutePolyline, setStationsRoutePolyline] = useState<Coordinate[]>([]);
  const [loadingRoute, setLoadingRoute] = useState(false);
  const MAX_API_CALLS_PER_SESSION = 50; // Increased for route segments

  useEffect(() => {
    loadRoutes();
    requestLocationPermission();
  }, []);

  useEffect(() => {
    if (selectedRoute) {
      loadStations(selectedRoute.id);
      const unsubscribe = loadActiveBuses(selectedRoute.id);
      return () => {
        if (unsubscribe) unsubscribe();
      };
    }
  }, [selectedRoute]);

  // Fetch route polyline when stations are loaded
  useEffect(() => {
    if (stations.length > 1) {
      fetchCompleteRoute();
    } else {
      setStationsRoutePolyline([]);
    }
  }, [stations]);

  const requestLocationPermission = async () => {
    try {
      const { status } = await Location.requestForegroundPermissionsAsync();
      if (status === 'granted') {
        const location = await Location.getCurrentPositionAsync({});
        const userCoords = {
          latitude: location.coords.latitude,
          longitude: location.coords.longitude
        };
        setUserLocation(userCoords);
        console.log('User location:', userCoords);
      } else {
        Alert.alert('Permission Denied', 'Location permission is required');
      }
    } catch (error) {
      console.error('Location error:', error);
    }
  };

  const loadRoutes = async () => {
    try {
      const routesCollection = collection(db, 'route');
      const routesSnapshot = await getDocs(routesCollection);
      const routesData: Route[] = routesSnapshot.docs.map(doc => ({
        id: doc.id,
        name: doc.data().name || doc.id,
        color: doc.data().color || '#1E1E1E'
      }));
      console.log('Routes loaded:', routesData);
      setRoutes(routesData);
      if (routesData.length > 0) {
        setSelectedRoute(routesData[0]);
      }
    } catch (error) {
      console.error('Error loading routes:', error);
      Alert.alert('Error', 'Failed to load routes');
    }
  };

  const loadStations = async (routeId: string) => {
    try {
      const stationsQuery = query(
        collection(db, 'stations'),
        where('routeId', '==', routeId),
        orderBy('order', 'asc')
      );
      const stationsSnapshot = await getDocs(stationsQuery);
      const stationsData: Station[] = stationsSnapshot.docs.map(doc => {
        const data = doc.data();
        const coords = data.Coordinates || data.coordinates || {};
        return {
          id: doc.id,
          name: data.name,
          coordinates: {
            latitude: coords.latitude || coords['latitude '],
            longitude: coords.longitude || coords['longitude '] || coords['longittude']
          },
          order: data.order,
          routeId: data.routeId
        };
      }).filter(station => 
        station.coordinates.latitude && station.coordinates.longitude
      ) as Station[];
      console.log('Stations loaded:', stationsData);
      setStations(stationsData);
    } catch (error) {
      console.error('Error loading stations:', error);
    }
  };

  const loadActiveBuses = (routeId: string) => {
    try {
      const busesQuery = query(
        collection(db, 'activeBuses'),
        where('routeId', '==', routeId),
        where('isActive', '==', true)
      );

      const unsubscribe = onSnapshot(busesQuery, snapshot => {
        const busesData: Bus[] = snapshot.docs.map(doc => {
          const data = doc.data();
          return {
            id: doc.id,
            currentLocation: data.currentLocation || data.CurrentLocation,
            nextStationId: data.nextStationId,
            routeId: data.routeId,
            isActive: data.isActive
          };
        }) as Bus[];
        console.log('Active buses loaded:', busesData);
        setActiveBuses(busesData);
      });

      return unsubscribe;
    } catch (error) {
      console.error('Error loading buses:', error);
    }
  };

  const decodePolyline = (encoded: string): Coordinate[] => {
    const poly: Coordinate[] = [];
    let index = 0;
    const len = encoded.length;
    let lat = 0;
    let lng = 0;

    while (index < len) {
      let b;
      let shift = 0;
      let result = 0;
      do {
        b = encoded.charCodeAt(index++) - 63;
        result |= (b & 0x1f) << shift;
        shift += 5;
      } while (b >= 0x20);
      const dlat = (result & 1) !== 0 ? ~(result >> 1) : result >> 1;
      lat += dlat;

      shift = 0;
      result = 0;
      do {
        b = encoded.charCodeAt(index++) - 63;
        result |= (b & 0x1f) << shift;
        shift += 5;
      } while (b >= 0x20);
      const dlng = (result & 1) !== 0 ? ~(result >> 1) : result >> 1;
      lng += dlng;

      poly.push({
        latitude: lat / 1e5,
        longitude: lng / 1e5,
      });
    }
    return poly;
  };

  const getDirectionsRoute = async (
    origin: Coordinate,
    destination: Coordinate,
    mode: 'driving' | 'walking' = 'walking'
  ): Promise<Coordinate[]> => {
    // Create cache key from coordinates
    const cacheKey = `${mode}-${origin.latitude.toFixed(6)},${origin.longitude.toFixed(6)}-${destination.latitude.toFixed(6)},${destination.longitude.toFixed(6)}`;
    
    // Check if route is already cached
    if (routeCache.has(cacheKey)) {
      console.log('Using cached route');
      return routeCache.get(cacheKey)!;
    }

    // Check API call limit
    if (apiCallCount >= MAX_API_CALLS_PER_SESSION) {
      console.warn('API call limit reached');
      return [origin, destination];
    }

    try {
      const originStr = `${origin.latitude},${origin.longitude}`;
      const destinationStr = `${destination.latitude},${destination.longitude}`;
      
      const url = `https://maps.googleapis.com/maps/api/directions/json?origin=${originStr}&destination=${destinationStr}&mode=${mode}&key=${GOOGLE_MAPS_API_KEY}`;
      
      console.log(`Making API call ${apiCallCount + 1}/${MAX_API_CALLS_PER_SESSION}`);
      const response = await fetch(url);
      const data = await response.json();

      if (data.status === 'OK' && data.routes.length > 0) {
        const encodedPolyline = data.routes[0].overview_polyline.points;
        const decodedRoute = decodePolyline(encodedPolyline);
        
        // Cache the route
        setRouteCache(prev => new Map(prev).set(cacheKey, decodedRoute));
        setApiCallCount(prev => prev + 1);
        
        console.log('Route fetched and cached successfully');
        return decodedRoute;
      } else {
        console.error('Directions API error:', data.status, data.error_message);
        
        // If ZERO_RESULTS, likely user is too far away
        if (data.status === 'ZERO_RESULTS') {
          console.warn('No route found between points - likely too far apart');
        }
        
        return [origin, destination];
      }
    } catch (error) {
      console.error('Error fetching directions:', error);
      return [origin, destination];
    }
  };

  const fetchCompleteRoute = async () => {
    if (stations.length < 2) return;

    setLoadingRoute(true);
    console.log('Fetching complete route for stations...');

    try {
      const allCoordinates: Coordinate[] = [];

      // Fetch routes between consecutive stations
      for (let i = 0; i < stations.length - 1; i++) {
        const origin = stations[i].coordinates;
        const destination = stations[i + 1].coordinates;

        const segmentRoute = await getDirectionsRoute(origin, destination, 'driving');
        
        // Add segment coordinates (avoid duplicating connection points)
        if (i === 0) {
          allCoordinates.push(...segmentRoute);
        } else {
          allCoordinates.push(...segmentRoute.slice(1));
        }

        // Small delay to avoid rate limiting
        await new Promise(resolve => setTimeout(resolve, 100));
      }

      setStationsRoutePolyline(allCoordinates);
      console.log(`Complete route fetched: ${allCoordinates.length} points`);

      // Fit map to show all stations
      if (mapRef.current && allCoordinates.length > 0) {
        mapRef.current.fitToCoordinates(allCoordinates, {
          edgePadding: { top: 100, right: 50, bottom: 100, left: 50 },
          animated: true,
        });
      }
    } catch (error) {
      console.error('Error fetching complete route:', error);
      // Fallback to straight lines
      setStationsRoutePolyline(stations.map(s => s.coordinates));
    } finally {
      setLoadingRoute(false);
    }
  };

  const handleLocateStation = async () => {
    if (!userLocation || stations.length === 0) {
      Alert.alert('Error', 'Please select a route and enable location');
      return;
    }

    setLoading(true);

    try {
      let nearestStation: Station | null = null;
      let minDistance = Infinity;

      console.log('Finding nearest station from:', userLocation);

      for (const station of stations) {
        console.log('Checking station:', station.name, station.coordinates);
        const distance = getDistance(userLocation, station.coordinates);
        console.log('Distance:', distance, 'meters');
        
        if (distance < minDistance) {
          minDistance = distance;
          nearestStation = station;
        }
      }

      if (nearestStation) {
        const {
          coordinates: { latitude, longitude },
          name
        } = nearestStation;

        console.log('Nearest station found:', name, nearestStation.coordinates);

        // Get directions route (with caching)
        const routeCoordinates = await getDirectionsRoute(
          userLocation,
          nearestStation.coordinates,
          'walking'
        );
        
        setUserToStationRoute(routeCoordinates);

        // Animate map to show the route
        mapRef.current?.fitToCoordinates(
          [userLocation, nearestStation.coordinates],
          {
            edgePadding: { top: 150, right: 50, bottom: 150, left: 50 },
            animated: true,
          }
        );

        Alert.alert(
          'Nearest Station',
          `${name}\nDistance: ${Math.round(minDistance)} meters (${(minDistance / 1000).toFixed(2)} km)\n\nAPI Calls: ${apiCallCount}/${MAX_API_CALLS_PER_SESSION}`,
          [{ text: 'OK' }]
        );
      }
    } catch (error) {
      console.error('Error locating station:', error);
      Alert.alert('Error', 'Failed to find nearest station');
    } finally {
      setLoading(false);
    }
  };

  const handleRouteSelect = (route: Route) => {
    setSelectedRoute(route);
    setDropdownVisible(false);
    setUserToStationRoute(null);
  };

  return (
    <SafeAreaView style={styles.container}>
      <StatusBar barStyle="dark-content" backgroundColor="transparent" translucent />

      <MapView
        ref={mapRef}
        style={styles.map}
        initialRegion={{
          latitude: 14.6507,
          longitude: 121.0494,
          latitudeDelta: 0.0922,
          longitudeDelta: 0.0421,
        }}
      >
        {/* Bus route polyline (follows roads) */}
        {stationsRoutePolyline.length > 0 && selectedRoute && (
          <Polyline
            coordinates={stationsRoutePolyline}
            strokeColor={selectedRoute.color}
            strokeWidth={4}
          />
        )}

        {/* User to station route (blue line) */}
        {userToStationRoute && (
          <Polyline
            coordinates={userToStationRoute}
            strokeColor="#4285F4"
            strokeWidth={5}
            lineDashPattern={[10, 5]}
          />
        )}

        {/* User location marker */}
        {userLocation && (
          <Marker
            coordinate={userLocation}
            title="Your Location"
          >
            <View style={styles.userMarker}>
              <View style={styles.userMarkerInner} />
            </View>
          </Marker>
        )}

        {/* Station markers */}
        {stations.map(station => (
          <Marker
            key={station.id}
            coordinate={station.coordinates}
            title={station.name}
            description={`Order: ${station.order}`}
          >
            <View style={[styles.stationMarker, { backgroundColor: selectedRoute?.color || '#9B59B6' }]}>
              <Text style={styles.stationMarkerText}>{station.order}</Text>
            </View>
          </Marker>
        ))}

        {/* Active bus markers */}
        {activeBuses.map(bus => (
          <Marker
            key={bus.id}
            coordinate={bus.currentLocation}
            title={`Bus ${bus.id}`}
          >
            <View style={styles.busMarker}>
              <Text style={styles.busMarkerText}>🚌</Text>
            </View>
          </Marker>
        ))}
      </MapView>

      {loadingRoute && (
        <View style={styles.loadingRouteIndicator}>
          <ActivityIndicator color="#9B59B6" size="small" />
          <Text style={styles.loadingRouteText}>Loading route...</Text>
        </View>
      )}

      <View style={styles.topOverlay}>
        <View style={styles.dropdownContainer}>
          <TouchableOpacity
            style={styles.dropdownButton}
            onPress={() => setDropdownVisible(!dropdownVisible)}
          >
            <Text style={styles.dropdownButtonText}>
              {selectedRoute?.name || 'Select Route'}
            </Text>
            <Text style={styles.dropdownArrow}>{dropdownVisible ? '▲' : '▼'}</Text>
          </TouchableOpacity>

          {dropdownVisible && (
            <ScrollView style={styles.dropdownMenu} scrollEnabled={false}>
              {routes.map((route, index) => (
                <TouchableOpacity
                  key={route.id}
                  style={[
                    styles.dropdownItem,
                    selectedRoute?.id === route.id && styles.dropdownItemActive,
                    index === routes.length - 1 && styles.dropdownItemLast
                  ]}
                  onPress={() => handleRouteSelect(route)}
                >
                  <Text style={[
                    styles.dropdownItemText,
                    selectedRoute?.id === route.id && styles.dropdownItemTextActive
                  ]}>
                    {route.name}
                  </Text>
                </TouchableOpacity>
              ))}
            </ScrollView>
          )}
        </View>
      </View>

      <View style={styles.bottomOverlay}>
        <View style={styles.floatingButtonContainer}>
          <TouchableOpacity style={styles.floatingButton} activeOpacity={0.8}>
            <Image
              source={require('../../assets/images/RUTA PH Images/Home_ICON.png')}
              style={styles.buttonIcon}
            />
            <Text style={styles.buttonLabel}>Home</Text>
          </TouchableOpacity>

          <TouchableOpacity
            style={[styles.floatingButton, styles.centerButton]}
            onPress={handleLocateStation}
            disabled={loading}
            activeOpacity={0.8}
          >
            {loading ? (
              <ActivityIndicator color="#FFFFFF" size="small" />
            ) : (
              <>
                <Image
                  source={require('../../assets/images/RUTA PH Images/Pin_ICON.png')}
                  style={styles.buttonIcon}
                />
                <Text style={styles.buttonLabel}>Locate Station</Text>
              </>
            )}
          </TouchableOpacity>

          <TouchableOpacity style={styles.floatingButton} activeOpacity={0.8}>
            <Image
              source={require('../../assets/images/RUTA PH Images/Profile_ICON.png')}
              style={styles.buttonIcon}
            />
            <Text style={styles.buttonLabel}>Profile</Text>
          </TouchableOpacity>
        </View>
      </View>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: '#000000',
  },
  map: {
    ...StyleSheet.absoluteFillObject,
  },
  loadingRouteIndicator: {
    position: 'absolute',
    top: 100,
    alignSelf: 'center',
    backgroundColor: 'rgba(255, 255, 255, 0.95)',
    paddingHorizontal: 20,
    paddingVertical: 10,
    borderRadius: 20,
    flexDirection: 'row',
    alignItems: 'center',
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.25,
    shadowRadius: 4,
    elevation: 5,
  },
  loadingRouteText: {
    marginLeft: 10,
    fontSize: 14,
    color: '#1E1E1E',
    fontWeight: '600',
  },
  topOverlay: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    zIndex: 100,
    pointerEvents: 'box-none',
  },
  dropdownContainer: {
    paddingHorizontal: 16,
    paddingVertical: 12,
    zIndex: 100,
    pointerEvents: 'auto',
  },
  dropdownButton: {
    backgroundColor: '#FFFFFF',
    paddingHorizontal: 16,
    paddingVertical: 12,
    borderRadius: 8,
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    borderWidth: 2,
    borderColor: '#9B59B6',
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.15,
    shadowRadius: 4,
    elevation: 5,
  },
  dropdownButtonText: {
    fontSize: 16,
    fontWeight: '600',
    color: '#1E1E1E',
  },
  dropdownArrow: {
    fontSize: 12,
    color: '#9B59B6',
  },
  dropdownMenu: {
    marginTop: 8,
    marginHorizontal: 0,
    backgroundColor: '#FFFFFF',
    borderRadius: 8,
    borderWidth: 1,
    borderColor: '#E4E2DD',
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 4 },
    shadowOpacity: 0.25,
    shadowRadius: 8,
    elevation: 10,
    zIndex: 1000,
  },
  dropdownItem: {
    paddingHorizontal: 16,
    paddingVertical: 12,
    borderBottomWidth: 1,
    borderBottomColor: '#E4E2DD',
  },
  dropdownItemLast: {
    borderBottomWidth: 0,
  },
  dropdownItemActive: {
    backgroundColor: '#F0E5FF',
  },
  dropdownItemText: {
    fontSize: 16,
    color: '#666666',
  },
  dropdownItemTextActive: {
    color: '#9B59B6',
    fontWeight: '600',
  },
  bottomOverlay: {
    position: 'absolute',
    bottom: 0,
    left: 0,
    right: 0,
    zIndex: 10,
  },
  floatingButtonContainer: {
    flexDirection: 'row',
    backgroundColor: '#1E1E1E',
    paddingVertical: 16,
    paddingHorizontal: 16,
    justifyContent: 'space-around',
    alignItems: 'center',
    marginHorizontal: 16,
    marginBottom: 16,
    borderRadius: 16,
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 4 },
    shadowOpacity: 0.3,
    shadowRadius: 8,
    elevation: 8,
  },
  floatingButton: {
    alignItems: 'center',
    justifyContent: 'center',
    flex: 1,
    paddingVertical: 8,
  },
  centerButton: {
    paddingHorizontal: 12,
  },
  buttonIcon: {
    width: 28,
    height: 28,
    marginBottom: 6,
    resizeMode: 'contain',
  },
  buttonLabel: {
    fontSize: 12,
    color: '#FFFFFF',
    fontWeight: '600',
  },
  userMarker: {
    width: 20,
    height: 20,
    borderRadius: 10,
    backgroundColor: 'rgba(66, 133, 244, 0.3)',
    justifyContent: 'center',
    alignItems: 'center',
    borderWidth: 2,
    borderColor: '#FFFFFF',
  },
  userMarkerInner: {
    width: 12,
    height: 12,
    borderRadius: 6,
    backgroundColor: '#4285F4',
  },
  stationMarker: {
    width: 30,
    height: 30,
    borderRadius: 15,
    justifyContent: 'center',
    alignItems: 'center',
    borderWidth: 2,
    borderColor: '#FFFFFF',
  },
  stationMarkerText: {
    color: '#FFFFFF',
    fontWeight: 'bold',
    fontSize: 12,
  },
  busMarker: {
    width: 40,
    height: 40,
    borderRadius: 20,
    backgroundColor: '#3B5BDB',
    justifyContent: 'center',
    alignItems: 'center',
    borderWidth: 2,
    borderColor: '#FFFFFF',
  },
  busMarkerText: {
    fontSize: 20,
  },
});